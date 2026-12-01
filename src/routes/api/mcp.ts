import { createFileRoute } from "@tanstack/react-router";
import { getApplication } from "../../server/runtime.js";

export const Route = createFileRoute("/api/mcp")({
  server: {
    handlers: {
      ANY: async ({ request }) => {
        const mcp = (await getApplication()).publicMcp;
        if (mcp === undefined) {
          return Response.json(
            { error: "infrastructure_unavailable", message: "Paseo Hub MCP is unavailable." },
            { status: 503 },
          );
        }
        return mcp.handle(request);
      },
    },
  },
});
