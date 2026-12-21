import { mount } from "svelte";
import "./app.css";
import App from "./App.svelte";
import { initTheme } from "$lib/theme";

import { initLanguage } from "$lib/i18n";

initTheme();

const target = document.getElementById("app");
if (!target) {
  throw new Error("Root element #app not found");
}

void initLanguage().then(() => mount(App, { target }));
