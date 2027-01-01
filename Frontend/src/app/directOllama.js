const origin = "http://localhost:11434";

async function send(path, body) {
  try {
    const response = await fetch(origin + path,{
      redirect:"error",credentials:"omit",referrerPolicy:"no-referrer",cache:"no-store",
      signal:AbortSignal.timeout(body ? 60000 : 5000),
      ...(body && {method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body)}),
    });
    if (!response.ok) throw Error();
    return await response.json();
  } catch {
    throw Error("Cannot reach Ollama. Check the local service, origin and browser permissions, or choose a cloud provider. Your checklist remains available.");
  }
}

export async function localModels() {
  const data = await send("/api/tags");
  const names = data.models?.filter(m => !m.remote_host && !m.remote_model)
    .map(m => m.name).filter(name => typeof name === "string" && name && !/[:-]cloud$/i.test(name));
  if (!names?.length) throw Error("Install a local model in Ollama, then connect again.");
  return names;
}

export async function localAnswer(model, prompt) {
  const data = await send("/api/chat",{
    model,stream:false,format:prompt.schema,options:{num_predict:600,num_ctx:8192},
    messages:[{role:"system",content:prompt.instructions},{role:"user",content:prompt.input}],
  });
  try {
    const text = data.message.content;
    if (!data.done || data.done_reason === "length" || typeof text !== "string" || text.length > 16384) throw Error();
    const parsed = JSON.parse(text);
    const output = {};
    for (const name of prompt.schema.required) {
      if (typeof parsed[name] !== "string" || !parsed[name].trim()) throw Error();
      output[name] = parsed[name].trim();
    }
    return output;
  } catch {
    throw Error("Ollama returned incomplete feedback. Try another local model or provider.");
  }
}
