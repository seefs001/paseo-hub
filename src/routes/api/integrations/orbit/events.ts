import { createFileRoute } from "@tanstack/react-router";
import { handleProviderRequest } from "../../../../server/runtime.js";

export const Route = createFileRoute("/api/integrations/orbit/events")({
  server: {
    handlers: { POST: ({ request }) => handleProviderRequest("orbit.events", request) },
  },
});
