import { sendJson } from "../lib/smoke.js";

export default function handler(req, res) {
  sendJson(res, 200, { ok: true, service: "akinator-client vercel smoke" });
}
