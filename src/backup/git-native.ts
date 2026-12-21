import { execFile } from "node:child_process";
import { accessSync, constants, existsSync, realpathSync, statSync } from "node:fs";
import { lstat, mkdir, readFile, readdir, writeFile } from "node:fs/promises";

import { delimiter, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";

// Git for Windows understands /dev/null, including in upload-pack's shell.
// Node's Windows device path is neither a Git config path nor shell-safe.
const devNull = "/dev/null";
const marker = "opencode-mem-cache-v1";
const maxBytes = 128 * 1024 * 1024;

function projectRoot() {
  const cwd = realpathSync.native(process.cwd());
  for (let dir = cwd; dirname(dir) !== dir; dir = dirname(dir)) {
    if (existsSync(join(dir, ".git")) || existsSync(join(dir, ".opencode-mem-project"))) return dir;
  }
  return cwd;
}

// Resolve the client ourselves and constrain lookup for Git's child commands too.
function trustedGit(cache: string, remote: string) {
  const roots = [projectRoot(), realpathSync.native(cache)];
  if (isAbsolute(remote)) roots.push(remote);
  const untrusted = (path: string) =>
    roots.some((root) => {
      const rel = relative(root, path);
      return rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
    });
  const windows = process.platform === "win32";
  const git = windows ? "git.exe" : "git";
  const dirs = new Set<string>();
  let executable: string | undefined;
  for (const raw of (process.env.PATH ?? "").split(delimiter)) {
    const entry = raw.replace(/^"(.*)"$/, "$1");
    if (!isAbsolute(entry) || (windows && !/^[a-z]:[\\/]/i.test(entry)) || untrusted(entry))
      continue;
    try {
      const dir = realpathSync.native(entry);
      if (dir.includes(delimiter) || untrusted(dir) || !statSync(dir).isDirectory()) continue;
      const candidate = join(dir, git);
      const ssh = join(dir, windows ? "ssh.exe" : "ssh");
      if ([candidate, ssh].some((file) => existsSync(file) && untrusted(realpathSync.native(file))))
        continue;
      dirs.add(dir);
      if (!executable && statSync(candidate, { throwIfNoEntry: false })?.isFile()) {
        accessSync(candidate, constants.X_OK);
        executable = realpathSync.native(candidate);
      }
    } catch {
      // Ignore missing or inaccessible PATH entries.
    }
  }
  if (!executable) throw new Error("No trusted Git executable found on PATH");
  return { executable, path: [...dirs].join(delimiter) };
}

export function validateRemote(remote: string): void {
  if (/\p{Cc}/u.test(remote)) throw new Error("Invalid Git remote");
  if (isAbsolute(remote) && !/^[/\\]{2}/.test(remote) && !remote.split(/[/\\]/).includes(".."))
    return;
  // Restrict both the SSH destination and the path passed to the remote shell.
  const match =
    /^(?:https:\/\/|ssh:\/\/(?:[\w][\w.-]*@)?)([a-zA-Z0-9][\w.-]*)(?::\d{1,5})?\/([\w./-]+)$/.exec(
      remote
    ) ?? /^git@([a-zA-Z0-9][\w.-]*):([\w./-]+)$/.exec(remote);
  if (
    !match ||
    match[2]!.startsWith("-") ||
    match[2]!.split("/").some((part) => !part || part === "." || part === "..")
  )
    throw new Error("Invalid Git remote: expected HTTPS, SSH or an absolute bare repository");
}

// A local transport starts another Git process in the destination. Never let a
// supplied repository configure commands, includes, helpers or URL rewrites.
async function checkBare(dir: string): Promise<void> {
  const invalid = () => new Error("Expected a dedicated bare Git repository");
  for (const name of ["", "objects", "refs", "HEAD", "config"]) {
    const stat = await lstat(join(dir, name)).catch(() => null);
    if (!stat || (name === "HEAD" || name === "config" ? !stat.isFile() : !stat.isDirectory()))
      throw invalid();
  }
  for (const name of [
    ".git",
    "commondir",
    "config.worktree",
    "objects/info/alternates",
    "info/grafts",
    "shallow",
  ]) {
    if (await lstat(join(dir, name)).catch(() => null)) throw invalid();
  }
  const config = await readFile(join(dir, "config"), "utf8");
  const lines = config
    .trim()
    .split(/\r?\n/)
    .map((line) => line.trim().toLowerCase());
  if (
    lines.shift() !== "[core]" ||
    !lines.includes("bare = true") ||
    !lines.every((line) =>
      /^(?:repositoryformatversion = 0|(?:filemode|ignorecase|precomposeunicode|symlinks|longpaths) = (?:true|false)|bare = true)$/.test(
        line
      )
    )
  )
    throw invalid();
}

export class NativeGit {
  private readonly dir: string;
  private ready?: Promise<void>;
  private command?: ReturnType<typeof trustedGit>;

  constructor(
    dir: string,
    private readonly remote: string,
    private readonly sshKeyPath = ""
  ) {
    if (!dir || !isAbsolute(dir)) throw new Error("Expected absolute Git cache path");
    this.dir = resolve(dir);
    validateRemote(remote);
  }

  private async init() {
    await mkdir(this.dir, { recursive: true, mode: 0o700 });
    if (!(await lstat(this.dir)).isDirectory()) throw new Error("Invalid Git cache directory");
    const path = join(this.dir, marker);
    if (!(await readdir(this.dir)).length) {
      await this.run([
        "init",
        "--bare",
        "--template=",
        "--initial-branch=main",
        "--object-format=sha1",
        ".",
      ]);
      await writeFile(path, marker, { flag: "wx" });
    } else if ((await readFile(path, "utf8").catch(() => "")) !== marker) {
      throw new Error("Not an opencode-mem Git cache");
    }
  }

  async prepare(network = false) {
    await (this.ready ??= this.init());
    await checkBare(this.dir);
    if (network && isAbsolute(this.remote)) await checkBare(this.remote);
  }

  run(args: string[], input = "", allowFailure = false): Promise<{ stdout: string; code: number }> {
    // Git clears client config when invoking local upload/receive-pack.
    if (isAbsolute(this.remote) && ["push", "fetch", "ls-remote"].includes(args[0]!)) {
      const service = args[0] === "push" ? "receive-pack" : "upload-pack";
      args = [
        args[0]!,
        `--${service}=git -c core.hooksPath=${devNull} ${service}`,
        ...args.slice(1),
      ];
    }
    const command = (this.command ??= trustedGit(this.dir, this.remote));
    const env: NodeJS.ProcessEnv = {
      PATH: command.path,
      NoDefaultCurrentDirectoryInExePath: "1",
      SystemRoot: process.env.SystemRoot,
      TEMP: process.env.TEMP,
      TMP: process.env.TMP,
      HOME: devNull,
      XDG_CONFIG_HOME: devNull,
      LC_ALL: "C",
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_CONFIG_GLOBAL: devNull,
      GIT_TERMINAL_PROMPT: "0",
      GIT_ALLOW_PROTOCOL: isAbsolute(this.remote) ? "file" : "https:ssh",
      GIT_NO_REPLACE_OBJECTS: "1",
      GIT_SSH_VARIANT: "ssh",
      GIT_SSH_COMMAND:
        "ssh -F none -o BatchMode=yes -o StrictHostKeyChecking=yes -o ForwardAgent=no -o ConnectTimeout=10",
      SSH_AUTH_SOCK: process.env.SSH_AUTH_SOCK,
      SSH_ASKPASS_REQUIRE: "never",
    };
    if (
      this.sshKeyPath &&
      /^(ssh:\/\/|git@)/.test(this.remote) &&
      ["ls-remote", "fetch", "push"].includes(args[0]!)
    ) {
      const path = this.sshKeyPath;
      try {
        if (
          !isAbsolute(path) ||
          /^[/\\]{2}|\p{Cc}|%|\$\{/u.test(path) ||
          (process.platform === "win32" && !/^[a-z]:[/\\]/i.test(path)) ||
          !statSync(path).isFile()
        ) {
          throw new Error();
        }
        accessSync(path, constants.R_OK);
      } catch {
        return Promise.reject(
          new Error(
            "backup.git.sshKeyPath must point to a readable private key (absolute or ~/ path)"
          )
        );
      }
      // Git evaluates GIT_SSH_COMMAND in a shell. Keep the path out of shell source.
      env.OPENCODE_MEM_SSH_KEY = path;
      env.GIT_SSH_COMMAND += ' -o IdentitiesOnly=yes -i "$OPENCODE_MEM_SSH_KEY"';
    }
    return new Promise((resolve, reject) => {
      const child = execFile(
        command.executable,
        [
          "--git-dir=.",
          "-c",
          `core.hooksPath=${devNull}`,
          "-c",
          "credential.helper=",
          "-c",
          "http.followRedirects=false",
          "-c",
          "fetch.fsckObjects=true",
          "-c",
          "gc.auto=0",
          ...args,
        ],
        {
          cwd: this.dir,
          env,
          encoding: "utf8",
          timeout: 30000,
          killSignal: "SIGKILL",
          maxBuffer: maxBytes,
        },
        (error, stdout) => {
          // Never surface remote output, command arguments or credential material.
          if (error && (!allowFailure || typeof error.code !== "number" || error.killed))
            reject(
              new Error(`Git ${args[0]} failed${error.killed ? " (timeout or output limit)" : ""}`)
            );
          else resolve({ stdout, code: Number(error?.code ?? 0) });
        }
      );
      child.stdin?.on("error", () => {
        /* Early exit is reported by execFile. */
      });
      child.stdin?.end(input);
    });
  }
}
