import { createServer } from "vite";

export default async function setup(): Promise<void> {
  const server = await createServer({
    server: { host: "127.0.0.1", port: 0, strictPort: false, watch: null },
  });
  await server.listen();
  await server.close();
}
