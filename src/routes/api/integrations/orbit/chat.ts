import { createFileRoute } from "@tanstack/react-router";
import { handleProviderRequest } from "../../../../server/runtime.js";

export const Route = createFileRoute("/api/integrations/orbit/chat")({
  server: {
    handlers: { POST: ({ request }) => handleProviderRequest("orbit.chat", request) },
  },
});
