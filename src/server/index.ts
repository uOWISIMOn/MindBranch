import { buildApp } from "./app";
import { loadConfig } from "./config";

const config = loadConfig();
const app = await buildApp(config);

try {
  await app.listen({ port: config.port, host: config.host });
  app.log.info(`MindBranch server listening on http://${config.host}:${config.port}`);
  if (!config.openAiApiKey && !config.mockMode) {
    app.log.warn("OPENAI_API_KEY is not configured; chat requests are disabled");
  }
} catch (error) {
  app.log.error(error);
  process.exit(1);
}
