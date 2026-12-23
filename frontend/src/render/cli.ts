import { text } from "node:stream/consumers";
import { render } from "./render";

try {
  const { bytes, ...facts } = await render(JSON.parse(await text(process.stdin)));
  process.stdout.write(JSON.stringify({ ...facts, audio: bytes.toString("base64") }));
} catch (error) {
  process.stdout.write(
    JSON.stringify({
      error: error instanceof Error ? error.message.slice(0, 512) : "Render failed",
    })
  );
}
