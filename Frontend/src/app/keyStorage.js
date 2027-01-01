export const providers = {
  openai:"OpenAI", gemini:"Gemini", anthropic:"Anthropic", groq:"Groq", openrouter:"OpenRouter", ollama:"Local Ollama",
};
export const storage = provider => "bench." + provider + ".key";

export function savedKey(provider) {
  try { return location.protocol === "https:" ? localStorage.getItem(storage(provider)) || "" : ""; }
  catch { return ""; }
}

export function initialSettings() {
  let provider;
  try { provider = localStorage.getItem("bench.provider"); } catch { /* storage is optional */ }
  if (!Object.hasOwn(providers,provider) || provider === "ollama" || !savedKey(provider)) provider = "openai";
  return {provider,apiKey:savedKey(provider)};
}
