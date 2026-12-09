import { createHash, randomUUID } from "node:crypto";
import type { Database, OrbitConnectionRecord } from "../db/types.js";
import { DeploymentProjects } from "../project-deployments/index.js";
import type { OrbitProjectSummary, OrbitWorkspaceOptions } from "../providers/orbit/client.js";
import type { OrbitCatalogProvider } from "../providers/registration.js";
import { readRunJournal } from "../workflows/journal.js";
import type { OrbitSetupProject, OrbitSetupResource, PublicOperationRepository } from "./types.js";

const MAX_ORBIT_SETUP_PROJECTS = 20;
const ORBIT_PROJECT_FETCH_CONCURRENCY = 5;

export interface DatabasePublicOperationRepositoryOptions {
  orbitCatalog?: OrbitCatalogProvider;
}

export function createDatabasePublicOperationRepository(
  database: Database,
  options?: DatabasePublicOperationRepositoryOptions,
): PublicOperationRepository {
  const deploymentProjects = new DeploymentProjects(database);
  return {
    readRunJournal(organizationId, triggerRunId) {
      return readRunJournal(database, organizationId, triggerRunId);
    },
    async listActiveProjects(organizationId) {
      return (await database.listProjectsForOrganization(organizationId))
        .filter((project) => project.status === "active")
        .map(({ id, name, slug }) => ({ id, name, slug }));
    },
    async listConfigurationResources(organizationId) {
      const [{ connections, repositories }, daemons] = await Promise.all([
        providerResources(database, organizationId),
        database.listDaemonsForOrganization(organizationId),
      ]);
      return {
        daemons: daemons
          .filter(
            ({ status, permissions }) => status === "active" && permissions.includes("hub.execute"),
          )
          .map(({ id, slug }) => ({ id, slug })),
        github: connections.github.map(({ id, slug, accountLogin, accountType }) => ({
          slug,
          accountLogin,
          accountType,
          repositories: repositories
            .filter(({ connectionId }) => connectionId === id)
            .map(({ fullName }) => fullName),
        })),
        discord: connections.discord.map(({ slug, guildName }) => ({ slug, guildName })),
        slack: connections.slack.map(({ slug, teamName }) => ({ slug, teamName })),
        linear: connections.linear.map(({ slug, linearOrganizationName }) => ({
          slug,
          organizationName: linearOrganizationName,
        })),
        telegram: (connections.telegram ?? []).map(({ slug, chatTitle }) => ({ slug, chatTitle })),
        orbit: (connections.orbit ?? []).map(({ slug, workspaceName }) => ({
          slug,
          workspaceName,
        })),
      };
    },
    async listSetupResources(organizationId) {
      const { connections, repositories } = await providerResources(database, organizationId);
      const orbit = await listOrbitSetupResources(connections.orbit ?? [], options?.orbitCatalog);
      return {
        github: connections.github.map(({ id, slug, accountLogin, accountType }) => ({
          slug,
          accountLogin,
          accountType,
          repositories: repositories
            .filter(({ connectionId }) => connectionId === id)
            .map(({ fullName }) => fullName),
        })),
        discord: connections.discord.map(({ guildId, guildName }) => ({ guildId, guildName })),
        slack: connections.slack.map(({ teamId, teamName }) => ({ teamId, teamName })),
        ...(orbit.length > 0 ? { orbit } : {}),
      };
    },
    async resolveManualRunProject(organizationId, triggerName, projectSlug) {
      const organizationTrigger = (await database.listOrganizationTriggers(organizationId)).find(
        ({ name }) => name === triggerName,
      );
      if (organizationTrigger !== undefined) {
        return organizationTrigger.enabled
          ? { status: "resolved", id: organizationTrigger.runtimeProjectId }
          : { status: "disabled" };
      }
      const project = await database.findProjectBySlugForOrganization(organizationId, projectSlug);
      return project === undefined || project.status !== "active"
        ? undefined
        : { status: "resolved", id: project.id };
    },
    resolveDeploymentProject: (input) => deploymentProjects.resolve(input),
    async findManualRun(providerEventReceiptId, trigger) {
      return (await database.findTriggerRunsByProviderEventReceiptId(providerEventReceiptId)).find(
        (candidate) => candidate.configuredTriggerName === trigger,
      );
    },
    async issueEnrollmentToken(authorization, input) {
      const issued = await database.issueEnrollmentToken({
        id: randomUUID(),
        verifier: createHash("sha256").update(input.token).digest("base64url"),
        organizationId: authorization.organizationId,
        ...(authorization.kind === "apiKey"
          ? { issuedByApiKeyId: authorization.credentialId }
          : { issuedByCliCredentialId: authorization.credentialId }),
        expiresAt: input.expiresAt,
        consumedAt: null,
      });
      return issued ? "issued" : "credential_revoked";
    },
  };
}

async function providerResources(database: Database, organizationId: string) {
  const [connections, repositories] = await Promise.all([
    database.organizationConnectionUsage(organizationId),
    database.listGitHubRepositories(organizationId),
  ]);
  return { connections, repositories };
}

async function listOrbitSetupResources(
  connections: readonly OrbitConnectionRecord[],
  orbitCatalog: OrbitCatalogProvider | undefined,
): Promise<OrbitSetupResource[]> {
  if (connections.length === 0) return [];
  return Promise.all(
    connections.map((connection) => readOrbitWorkspaceSetup(connection, orbitCatalog)),
  );
}

async function readOrbitWorkspaceSetup(
  connection: OrbitConnectionRecord,
  orbitCatalog: OrbitCatalogProvider | undefined,
): Promise<OrbitSetupResource> {
  const base = {
    slug: connection.slug,
    workspaceId: connection.workspaceId,
    workspaceName: connection.workspaceName,
  };
  if (orbitCatalog === undefined) {
    return { ...base, members: [], projects: [] };
  }
  let workspace: OrbitWorkspaceOptions;
  try {
    workspace = await orbitCatalog.workspaceOptions(connection.workspaceId);
  } catch {
    return { ...base, members: [], projects: [] };
  }
  const members = workspace.members.map(({ id, name }) => ({ id, name }));
  const detailedCount = Math.min(workspace.projects.length, MAX_ORBIT_SETUP_PROJECTS);
  const projects: OrbitSetupProject[] = [];
  for (let offset = 0; offset < detailedCount; offset += ORBIT_PROJECT_FETCH_CONCURRENCY) {
    const batch = workspace.projects.slice(
      offset,
      Math.min(offset + ORBIT_PROJECT_FETCH_CONCURRENCY, detailedCount),
    );
    const resolved = await Promise.all(
      batch.map((project) => readOrbitProjectSetup(orbitCatalog, connection.workspaceId, project)),
    );
    projects.push(...resolved);
  }
  for (const project of workspace.projects.slice(detailedCount)) {
    projects.push({
      id: project.id,
      key: project.key,
      name: project.name,
      statuses: [],
      labels: [],
    });
  }
  return { ...base, members, projects };
}

async function readOrbitProjectSetup(
  orbitCatalog: OrbitCatalogProvider,
  workspaceId: string,
  project: OrbitProjectSummary,
): Promise<OrbitSetupProject> {
  try {
    const projectOptions = await orbitCatalog.projectOptions(workspaceId, project.id);
    return {
      id: project.id,
      key: project.key,
      name: project.name,
      statuses: projectOptions.statuses.map(({ id, name, category, position }) => ({
        id,
        name,
        category,
        position,
      })),
      labels: projectOptions.labels.map(({ id, name }) => ({ id, name })),
    };
  } catch {
    return {
      id: project.id,
      key: project.key,
      name: project.name,
      statuses: [],
      labels: [],
    };
  }
}
