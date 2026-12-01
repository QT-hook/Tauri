import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";

if (import.meta.env.PROD) {
  document.addEventListener("contextmenu", (event) => {
    if (!(event.target instanceof Element) || !event.target.closest("input, textarea, .select-text")) {
      event.preventDefault();
    }
  });
}

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
