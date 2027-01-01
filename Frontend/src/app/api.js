import { localAnswer } from "./directOllama";

const messages = {
  busy: "All runners are busy. Try again in two seconds.",
  room_limit: "Room limit reached. Resume an existing round or try again later.",
  run_limit: "Run limit reached. Wait one minute before running again.",
  sandbox_unavailable: "Runner unavailable. Your code is saved. Check the local Docker stack.",
  out_of_sync: "The editor changed. Check your code and try again.",
  unauthorized: "Access expired. Return to History to resume.",
  resume_expired: "This session expired or was signed out.",
  frozen: "This round is already submitted.",
  time_up: "Time is up. Your code will be submitted automatically.",
  sample_required: "Run the current code first. Explain Failure needs a failing sample.",
  https_required: "Open Bench over HTTPS to use a personal key.",
  invalid_key: "Check the OpenAI key in Settings.",
  key_required: "Add a personal OpenAI key to regenerate.",
};
export async function request(path, room, body, extra = {}) {
  const response = await fetch("/api/" + path, {
    redirect: "error",
    method: body ? "POST" : "GET",
    headers: {
      ...extra,
      ...(room && { Authorization: "Bearer " + room.roomToken }),
      ...(body && { "Content-Type": "application/json" }),
    },
    body: JSON.stringify(body),
  });
  if (response.status === 204) return;
  const value = await response.json();
  if (!response.ok) throw Error(messages[value.error] || "Request failed. Please retry.");
  return value;
}

export async function ask(room, action, settings, revision) {
  const {apiKey,provider,local,model} = settings;
  if (apiKey && location.protocol !== "https:") throw Error(messages.https_required);
  const review = ["generate","regenerate"].includes(action);
  if (local) {
    const prompt = await request("rooms/" + room.roomId + (review ? "/debrief/local" : "/ai/local"),
      room, review ? {} : {action,revision});
    const sections = await localAnswer(model,prompt);
    return review ? {generated:sections,source:"Ollama · " + model,truncated:prompt.truncated} :
      {status:"done",answer:sections.answer,truncated:prompt.truncated};
  }
  const path = "rooms/" + room.roomId + (review ? "/debrief/" + action : "/ai");
  return request(path, room, review ? {} : { action, revision }, {
    "Idempotency-Key": crypto.randomUUID(),
    ...(apiKey && { "x-ai-key": apiKey,"x-ai-provider":provider }),
  });
}
export const languageName = lang => lang === "javascript" ? "JavaScript" : "Python";
export const modeName = mode => mode === "debug" ? "Debug" : "Classic";
