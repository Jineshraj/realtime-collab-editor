import * as monaco from "monaco-editor/esm/vs/editor/editor.api.js";
import "monaco-editor/esm/vs/basic-languages/javascript/javascript.contribution.js";
import "monaco-editor/esm/vs/basic-languages/python/python.contribution.js";
import { getJavaScriptWorker } from "monaco-editor/esm/vs/language/typescript/monaco.contribution.js";
import EditorWorker from "monaco-editor/esm/vs/editor/editor.worker.js?worker";
import TypeScriptWorker from "monaco-editor/esm/vs/language/typescript/ts.worker.js?worker";

self.MonacoEnvironment = {
  getWorker(_, label) {
    return label === "typescript" || label === "javascript"
      ? new TypeScriptWorker() : new EditorWorker();
  },
};

monaco.editor.defineTheme("studio", {
  base: "vs-dark", inherit: true, rules: [],
  colors: {
    "editor.background": "#171412", "editor.foreground": "#ede9e5",
    "editor.lineHighlightBackground": "#201c18", "editorLineNumber.foreground": "#827870",
    "editorCursor.foreground": "#f47751",
  },
});

// Monaco's onLanguage event fires before the lazy tsMode import finishes.
// Retry only the registration race. Worker/CSP failures must remain visible.
async function javascriptWorker() {
  for (let retry = 0; ; retry++) {
    try {
      return await getJavaScriptWorker();
    } catch (error) {
      if (String(error) !== "JavaScript not registered!" || retry >= 6) throw error;
      await new Promise(resolve => setTimeout(resolve, 25 * 2 ** retry));
    }
  }
}

// Check a real request and reply, not just successful construction of a Worker.
export async function checkWorker(model) {
  if (model.getLanguageId() === "javascript") {
    const client = await (await javascriptWorker())(model.uri);
    await client.getSyntacticDiagnostics(model.uri.toString());
  } else {
    // Monaco bundles Python highlighting but has no built-in Python language server.
    await monaco.editor.colorize(model.getValue(), "python", {});
  }
}

export default monaco;
