import { z } from "zod";
import type { ApiKeyScope } from "../auth/api-key-contract.js";
import type {
  DispatchManualRunResult,
  GetTriggerResult,
  InspectCredentialResult,
  ReadRunJournalResult,
  InstallConfigurationResult,
  InstallTriggerResult,
  IssueEnrollmentTokenResult,
  ListConfigurationResourcesResult,
  ListSetupResourcesResult,
  ListProjectsResult,
  ListTriggersResult,
  RotateWebhookSecretResult,
  PublicOperations,
  ValidateConfigurationResult,
  ValidateTriggerResult,
} from "../public-operations/index.js";
import {
  CredentialIntrospectionSchema,
  DispatchManualRunRequestSchema,
  DispatchedManualRunSchema,
  EnrollmentTokenSchema,
  InstallConfigurationRequestSchema,
  InstallTriggerRequestSchema,
  InstalledConfigurationSchema,
  InstalledTriggerSchema,
  ProjectListSchema,
  TriggerExportSchema,
  TriggerListSchema,
  ConfigurationResourcesSchema,
  SetupResourcesSchema,
  ValidatedConfigurationSchema,
  TriggerYamlRequestSchema,
  ValidatedTriggerSchema,
  WebhookSecretRequestSchema,
  WebhookSecretSchema,
  RunJournalRequestSchema,
  RunJournalSchema,
} from "./contracts.js";

export type PublicOperationId =
  | "rotateWebhookSecret"
  | "listTriggers"
  | "getTrigger"
  | "inspectCredential"
  | "validateTrigger"
  | "installTrigger"
  | "listProjects"
  | "listConfigurationResources"
  | "listSetupResources"
  | "validateConfiguration"
  | "installConfiguration"
  | "dispatchManualRun"
  | "issueEnrollmentToken"
  | "readRunJournal";

export interface PublicOperationDefinition {
  id: PublicOperationId;
  method: "get" | "post";
  path: string;
  scope: ApiKeyScope | undefined;
  requestSchema?:
    | typeof InstallConfigurationRequestSchema
    | typeof InstallTriggerRequestSchema
    | typeof DispatchManualRunRequestSchema
    | typeof TriggerYamlRequestSchema
    | typeof WebhookSecretRequestSchema
    | typeof RunJournalRequestSchema;
  successSchema:
    | typeof CredentialIntrospectionSchema
    | typeof InstalledTriggerSchema
    | typeof ValidatedTriggerSchema
    | typeof InstalledConfigurationSchema
    | typeof ValidatedConfigurationSchema
    | typeof ProjectListSchema
    | typeof TriggerExportSchema
    | typeof TriggerListSchema
    | typeof ConfigurationResourcesSchema
    | typeof SetupResourcesSchema
    | typeof DispatchedManualRunSchema
    | typeof EnrollmentTokenSchema
    | typeof WebhookSecretSchema
    | typeof RunJournalSchema;
  successStatus: 200 | 201;
  resultMapping:
    | "credential"
    | "webhook-secret"
    | "trigger"
    | "trigger-validation"
    | "triggers"
    | "trigger-installation"
    | "projects"
    | "configuration-resources"
    | "setup-resources"
    | "validation"
    | "configuration"
    | "manual-run"
    | "enrollment-token"
    | "run-journal";
  summary: string;
  description: string;
  tag: "Triggers" | "Projects" | "Configurations" | "Runs" | "Daemons";
  responses: Readonly<Record<number, string>>;
  invoke(
    operations: PublicOperations,
    authorization: Parameters<PublicOperations["issueEnrollmentToken"]>[0],
    input: unknown,
  ): Promise<
    | InspectCredentialResult
    | RotateWebhookSecretResult
    | GetTriggerResult
    | ListProjectsResult
    | ListTriggersResult
    | ValidateTriggerResult
    | InstallTriggerResult
    | ListConfigurationResourcesResult
    | ListSetupResourcesResult
    | ValidateConfigurationResult
    | InstallConfigurationResult
    | DispatchManualRunResult
    | IssueEnrollmentTokenResult
    | ReadRunJournalResult
  >;
}

export const publicOperationManifest: readonly PublicOperationDefinition[] = [
  {
    id: "rotateWebhookSecret",
    method: "post",
    path: "/api/v1/triggers/webhook-secret",
    scope: "configuration:install",
    requestSchema: WebhookSecretRequestSchema,
    successSchema: WebhookSecretSchema,
    successStatus: 200,
    resultMapping: "webhook-secret",
    summary: "Create or rotate a webhook secret",
    description: "Replaces the Bearer secret and returns it once, along with the webhook path.",
    tag: "Triggers",
    responses: {
      200: "The webhook path and its new secret.",
      400: "The JSON request is malformed.",
      401: "The bearer credential is missing, malformed, or revoked.",
      403: "The bearer credential lacks configuration:install.",
      404: "No webhook trigger with this ID belongs to the organization.",
      422: "The trigger ID is invalid.",
      500: "The operation failed unexpectedly.",
      503: "Hub authentication or storage is unavailable.",
    },
    invoke: (operations, authorization, input) =>
      operations.rotateWebhookSecret(
        authorization,
        WebhookSecretRequestSchema.parse(input).triggerId,
      ),
  },
  {
    id: "listTriggers",
    method: "get",
    path: "/api/v1/triggers",
    scope: "configuration:validate",
    successSchema: TriggerListSchema,
    successStatus: 200,
    resultMapping: "triggers",
    summary: "List triggers",
    description: "Lists active organization triggers with their deployable YAML documents.",
    tag: "Triggers",
    responses: {
      200: "The organization's active trigger documents.",
      401: "The bearer credential is missing, malformed, or revoked.",
      403: "The bearer credential lacks configuration:validate.",
      500: "The operation failed unexpectedly.",
      503: "Hub authentication or storage is unavailable.",
    },
    invoke: (operations, authorization, input) => {
      const options = ListTriggersQuerySchema.parse(input);
      return operations.listTriggers(authorization, options);
    },
  },
  {
    id: "getTrigger",
    method: "get",
    path: "/api/v1/triggers/{triggerRef}",
    scope: "configuration:validate",
    successSchema: TriggerExportSchema,
    successStatus: 200,
    resultMapping: "trigger",
    summary: "Get one trigger",
    description: "Fetches one active trigger by UUID or name with its deployable YAML document.",
    tag: "Triggers",
    responses: {
      200: "The matching active trigger.",
      401: "The bearer credential is missing, malformed, or revoked.",
      403: "The bearer credential lacks configuration:validate.",
      404: "No trigger with this ID or name belongs to the organization.",
      500: "The operation failed unexpectedly.",
      503: "Hub authentication or storage is unavailable.",
    },
    invoke: async (operations, authorization, input) => {
      const triggerRef =
        typeof input === "object" && input !== null && "triggerRef" in input
          ? String((input as { triggerRef: unknown }).triggerRef)
          : "";
      if (operations.getTrigger !== undefined) {
        return operations.getTrigger(authorization, triggerRef);
      }
      const listed = await operations.listTriggers(authorization);
      if (listed.status !== "listed") return listed;
      const found = listed.triggers.find(
        (trigger) => trigger.id === triggerRef || trigger.name === triggerRef,
      );
      return found === undefined
        ? { status: "trigger_not_found" as const }
        : { status: "found" as const, trigger: found };
    },
  },
  {
    id: "inspectCredential",
    method: "get",
    path: "/api/v1/credential",
    scope: undefined,
    successSchema: CredentialIntrospectionSchema,
    successStatus: 200,
    resultMapping: "credential",
    summary: "Inspect current credential",
    description:
      "Returns the authenticated credential identity, organization ID, and granted scopes.",
    tag: "Configurations",
    responses: {
      200: "The authenticated credential metadata and scopes.",
      401: "The bearer credential is missing, malformed, or revoked.",
      500: "The operation failed unexpectedly.",
      503: "Hub authentication or storage is unavailable.",
    },
    invoke: (operations, authorization) =>
      operations.inspectCredential !== undefined
        ? operations.inspectCredential(authorization)
        : Promise.resolve({
            status: "inspected" as const,
            kind: authorization.kind,
            credentialId: authorization.credentialId,
            organizationId: authorization.organizationId,
            scopes: [...authorization.scopes],
          }),
  },
  {
    id: "validateTrigger",
    method: "post",
    path: "/api/v1/triggers/validate",
    scope: "configuration:validate",
    requestSchema: TriggerYamlRequestSchema,
    successSchema: ValidatedTriggerSchema,
    successStatus: 200,
    resultMapping: "trigger-validation",
    summary: "Validate one trigger",
    description:
      "Validates one self-contained trigger against organization resources and returns a dry-run diff against the active revision when one exists.",
    tag: "Triggers",
    responses: {
      200: "The trigger is valid.",
      400: "The JSON request is malformed.",
      401: "The bearer credential is missing, malformed, or revoked.",
      403: "The bearer credential lacks configuration:validate.",
      422: "The trigger YAML or referenced organization resource is invalid.",
      503: "Hub authentication or storage is unavailable.",
    },
    invoke: (operations, authorization, input) =>
      operations.validateTrigger(authorization, TriggerYamlRequestSchema.parse(input)),
  },
  {
    id: "installTrigger",
    method: "post",
    path: "/api/v1/triggers/install",
    scope: "configuration:install",
    requestSchema: InstallTriggerRequestSchema,
    successSchema: InstalledTriggerSchema,
    successStatus: 201,
    resultMapping: "trigger-installation",
    summary: "Install one trigger",
    description:
      "Creates or replaces an organization trigger by its YAML name. Supply expectedRevisionId for optimistic concurrency.",
    tag: "Triggers",
    responses: {
      201: "The trigger revision is active.",
      400: "The JSON request is malformed.",
      401: "The bearer credential is missing, malformed, or revoked.",
      403: "The bearer credential lacks configuration:install.",
      409: "The active revision does not match expectedRevisionId.",
      422: "The trigger YAML or referenced organization resource is invalid.",
      503: "Hub authentication or storage is unavailable.",
    },
    invoke: (operations, authorization, input) =>
      operations.installTrigger(authorization, InstallTriggerRequestSchema.parse(input)),
  },
  {
    id: "listProjects",
    method: "get",
    path: "/api/v1/projects",
    scope: "projects:read",
    successSchema: ProjectListSchema,
    successStatus: 200,
    resultMapping: "projects",
    summary: "List projects",
    description: "Lists active projects in the authenticated organization.",
    tag: "Projects",
    responses: {
      200: "The organization's active projects.",
      401: "The bearer credential is missing, malformed, or revoked.",
      403: "The bearer credential lacks projects:read.",
      500: "The operation failed unexpectedly.",
      503: "Hub authentication or storage is unavailable.",
    },
    invoke: (operations, authorization) => operations.listProjects(authorization),
  },
  {
    id: "listConfigurationResources",
    method: "get",
    path: "/api/v1/configuration-resources",
    scope: "configuration:validate",
    successSchema: ConfigurationResourcesSchema,
    successStatus: 200,
    resultMapping: "configuration-resources",
    summary: "List configuration resources",
    description:
      "Lists organization daemon and provider slugs that configuration validation resolves.",
    tag: "Configurations",
    responses: {
      200: "The organization's configuration resources.",
      401: "The bearer credential is missing, malformed, or revoked.",
      403: "The bearer credential lacks configuration:validate.",
      500: "The operation failed unexpectedly.",
      503: "Hub authentication or storage is unavailable.",
    },
    invoke: (operations, authorization) => operations.listConfigurationResources(authorization),
  },
  {
    id: "listSetupResources",
    method: "get",
    path: "/api/v1/setup-resources",
    scope: "configuration:validate",
    successSchema: SetupResourcesSchema,
    successStatus: 200,
    resultMapping: "setup-resources",
    summary: "List setup resources",
    description:
      "Lists provider-native identifiers and labels needed to author starter workflow filters.",
    tag: "Configurations",
    responses: {
      200: "The organization's setup resources.",
      401: "The bearer credential is missing, malformed, or revoked.",
      403: "The bearer credential lacks configuration:validate.",
      500: "The operation failed unexpectedly.",
      503: "Hub authentication or storage is unavailable.",
    },
    invoke: (operations, authorization) => operations.listSetupResources(authorization),
  },
  {
    id: "validateConfiguration",
    method: "post",
    path: "/api/v1/configurations/validate",
    scope: "configuration:validate",
    requestSchema: InstallConfigurationRequestSchema,
    successSchema: ValidatedConfigurationSchema,
    successStatus: 200,
    resultMapping: "validation",
    summary: "Validate configuration",
    description:
      "Resolves the deployment project and validates the same YAML, prompt-partial bundle, daemon, and provider resources as installation without creating a project, recording a revision, or changing active configuration.",
    tag: "Configurations",
    responses: {
      200: "The configuration is valid for the project.",
      400: "The JSON request is malformed or has invalid fields.",
      401: "The bearer credential is missing, malformed, or revoked.",
      403: "The bearer credential lacks configuration:validate.",
      404: "The project does not exist in the credential's organization.",
      422: "The YAML, supplied prompt partial bundle, or Hub configuration is invalid.",
      500: "The operation failed unexpectedly.",
      503: "Hub authentication or storage is unavailable.",
    },
    invoke: (operations, authorization, input) =>
      operations.validateConfiguration(
        authorization,
        InstallConfigurationRequestSchema.parse(input),
      ),
  },
  {
    id: "installConfiguration",
    method: "post",
    path: "/api/v1/configurations/install",
    scope: "configuration:install",
    requestSchema: InstallConfigurationRequestSchema,
    successSchema: InstalledConfigurationSchema,
    successStatus: 201,
    resultMapping: "configuration",
    summary: "Install and activate configuration",
    description:
      "Resolves or creates the deployment project, validates the complete canonical Hub bundle, records a configuration revision, and atomically activates it.",
    tag: "Configurations",
    responses: {
      201: "The new configuration revision is active.",
      400: "The JSON request is malformed or has invalid fields.",
      401: "The bearer credential is missing, malformed, or revoked.",
      403: "The bearer credential lacks configuration:install.",
      404: "The project does not exist in the credential's organization.",
      422: "The YAML, supplied prompt partial bundle, or Hub configuration is invalid.",
      500: "The operation failed unexpectedly.",
      503: "Hub authentication or storage is unavailable.",
    },
    invoke: (operations, authorization, input) =>
      operations.installConfiguration(
        authorization,
        InstallConfigurationRequestSchema.parse(input),
      ),
  },
  {
    id: "dispatchManualRun",
    method: "post",
    path: "/api/v1/manual-runs",
    scope: "runs:dispatch",
    requestSchema: DispatchManualRunRequestSchema,
    successSchema: DispatchedManualRunSchema,
    successStatus: 200,
    resultMapping: "manual-run",
    summary: "Dispatch a manual run",
    description:
      "Uses deliveryKey as caller-supplied request identity in the existing durable manual-event path.",
    tag: "Runs",
    responses: {
      200: "The durable manual event resolved to a run.",
      400: "The JSON request or trigger input is invalid.",
      401: "The bearer credential is missing, malformed, or revoked.",
      403: "The bearer credential lacks runs:dispatch or the actor is forbidden.",
      404: "The project, configuration, or manual trigger does not exist.",
      409: "The existing manual event path could not resolve a run.",
      500: "The operation failed unexpectedly.",
      503: "Hub authentication or storage is unavailable.",
    },
    invoke: (operations, authorization, input) =>
      operations.dispatchManualRun(authorization, DispatchManualRunRequestSchema.parse(input)),
  },
  {
    id: "issueEnrollmentToken",
    method: "post",
    path: "/api/v1/daemons/enrollment-tokens",
    scope: "daemons:enroll",
    successSchema: EnrollmentTokenSchema,
    successStatus: 201,
    resultMapping: "enrollment-token",
    summary: "Issue a daemon enrollment token",
    description: "Returns a short-lived, single-use token for enrolling one daemon.",
    tag: "Daemons",
    responses: {
      201: "A short-lived enrollment token was issued.",
      401: "The bearer credential is missing, malformed, or revoked.",
      403: "The bearer credential lacks daemons:enroll.",
      500: "The operation failed unexpectedly.",
      503: "Hub authentication or storage is unavailable.",
    },
    invoke: (operations, authorization) => operations.issueEnrollmentToken(authorization),
  },
  {
    id: "readRunJournal",
    method: "post",
    path: "/api/v1/runs/journal",
    scope: "projects:read",
    requestSchema: RunJournalRequestSchema,
    successSchema: RunJournalSchema,
    successStatus: 200,
    resultMapping: "run-journal",
    summary: "Read a run journal",
    description:
      "Returns the recorded facts of one trigger run: step transitions, dispatches, agent finish " +
      "claims, and output delivery outcomes, including outcomes Hub could not confirm.",
    tag: "Runs",
    responses: {
      200: "The run journal.",
      400: "The JSON request is malformed.",
      401: "The bearer credential is missing, malformed, or revoked.",
      403: "The bearer credential lacks projects:read.",
      404: "No trigger run with that ID exists in the credential's organization.",
      500: "The operation failed unexpectedly.",
      503: "Hub authentication or storage is unavailable.",
    },
    invoke: async (operations, authorization, input) =>
      operations.readRunJournal === undefined
        ? { status: "infrastructure_unavailable" as const }
        : operations.readRunJournal(authorization, RunJournalRequestSchema.parse(input)),
  },
];

const ListTriggersQuerySchema = z
  .object({
    query: z.string().optional(),
    cursor: z.string().optional(),
    limit: z.number().int().positive().optional(),
    includeYaml: z.boolean().optional(),
  })
  .optional();

export function publicOperation(id: PublicOperationId): PublicOperationDefinition {
  const definition = publicOperationManifest.find((candidate) => candidate.id === id);
  if (definition === undefined) throw new Error(`unknown public operation: ${id}`);
  return definition;
}
