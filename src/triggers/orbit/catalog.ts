import type { AuthServer } from "../../auth/server.js";
import type { Database } from "../../db/types.js";
import { resolveRouteTenant } from "../../projects/access.js";
import type { OrbitProjectOptions, OrbitWorkspaceOptions } from "../../providers/orbit/client.js";
import type { OrbitCatalogProvider } from "../../providers/registration.js";

/** The workspace and project filter options of an organization's Orbit connection, for the trigger form. */
export class OrbitCatalog {
  constructor(
    private readonly database: Database,
    private readonly auth: AuthServer,
    private readonly provider: OrbitCatalogProvider,
  ) {}

  async readWorkspace(
    request: Request,
    input: { organizationSlug: string; connectionSlug: string },
  ): Promise<OrbitWorkspaceOptions> {
    const workspaceId = await this.resolveWorkspaceId(request, input);
    return this.provider.workspaceOptions(workspaceId);
  }

  async readProject(
    request: Request,
    input: { organizationSlug: string; connectionSlug: string; projectId: string },
  ): Promise<OrbitProjectOptions> {
    const workspaceId = await this.resolveWorkspaceId(request, input);
    return this.provider.projectOptions(workspaceId, input.projectId);
  }

  private async resolveWorkspaceId(
    request: Request,
    input: { organizationSlug: string; connectionSlug: string },
  ): Promise<string> {
    const { tenant } = await resolveRouteTenant(this.auth, this.database, request, {
      organizationSlug: input.organizationSlug,
    });
    const usage = await this.database.organizationConnectionUsage(tenant.organization.id);
    const connection = (usage.orbit ?? []).find(({ slug }) => slug === input.connectionSlug);
    if (connection === undefined) throw new Error("orbit_connection_unavailable");
    return connection.workspaceId;
  }
}
