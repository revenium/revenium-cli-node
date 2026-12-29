import 'dotenv/config';
import { verifyApiKey } from "@revenium/cli";

const API_KEY = process.env.REVENIUM_API_KEY!;
const ENDPOINT = process.env.REVENIUM_ENDPOINT || "https://api.revenium.ai";

async function main() {
  console.log("API Key:", API_KEY ? "set" : "not set");

  const isValid = await verifyApiKey(ENDPOINT, API_KEY);

  console.log("Valid:", isValid);
}

main().catch(console.error);
