/* oxlint-disable eslint-plugin-react-perf/jsx-no-new-function-as-prop, eslint-plugin-react-perf/jsx-no-new-object-as-prop, eslint-plugin-react-perf/jsx-no-new-array-as-prop, eslint-plugin-react-perf/jsx-no-jsx-as-prop -- each integration grant binds its own fields and controls */
import { useServerFn } from "@tanstack/react-start";
import { Plus } from "lucide-react";
import { useEffect, useMemo, useRef } from "react";

import { CheckboxField } from "../components/app/checkbox-field.js";
import { Combobox, MultiCombobox, type ComboboxOption } from "../components/app/combobox.js";
import { FailureAlert } from "../components/app/failure-alert.js";
import { FormField } from "../components/app/form-field.js";
import { TwoLine } from "../components/app/two-line.js";
import { Button } from "../components/ui/button.js";
import { Textarea } from "../components/ui/textarea.js";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "../components/ui/dropdown-menu.js";
import { ProviderGlyph } from "../connections/provider-glyph.js";
import {
  channelIntegrationProviders,
  integrationActions,
  orbitIntegrationActions,
  type ChannelIntegrationProvider,
  type IntegrationAction,
  type IntegrationProvider,
  type OrbitIntegrationAction,
} from "../integration-tools/grants.js";
import type { OrbitProjectSummary } from "../providers/orbit/client.js";
import { useSnapshotQuery } from "../queries/index.js";
import type {
  IntegrationToolFormValue,
  OrbitToolFormValue,
  TriggerFieldErrors,
  TriggerFormValue,
  TriggerToolsFormValue,
} from "./configuration/editor.js";
import { orbitWorkspaceOptions, type TriggerSnapshot } from "./functions.js";

export type IntegrationAccessProvider = "github" | IntegrationProvider;

export interface IntegrationAccessDefinition {
  readonly provider: IntegrationAccessProvider;
  readonly label: string;
  readonly summary: string;
}

export const INTEGRATION_ACCESS_PROVIDERS: readonly IntegrationAccessDefinition[] = [
  {
    provider: "github",
    label: "GitHub",
    summary: "Scoped repository token",
  },
  {
    provider: "slack",
    label: "Slack",
    summary: "Scoped channel tools",
  },
  {
    provider: "discord",
    label: "Discord",
    summary: "Scoped channel tools",
  },
  {
    provider: "orbit",
    label: "Orbit",
    summary: "Scoped task and chat tools",
  },
];

const EMPTY_TOOL_GRANT: IntegrationToolFormValue = {
  connection: "",
  actions: [],
  channels: "",
};

const EMPTY_ORBIT_TOOL_GRANT: OrbitToolFormValue = {
  connection: "",
  actions: [],
  projects: [],
};

const EMPTY_OPTIONS: readonly ComboboxOption[] = [];

const DEFAULT_GITHUB_DURATION = "1h";

const TOOL_ACTION_LABELS: Record<IntegrationAction, string> = {
  read: "Read messages",
  post: "Post messages",
};

const ORBIT_ACTION_LABELS: Record<OrbitIntegrationAction, string> = {
  read: "Read tasks",
  write: "Write tasks",
  post_chat: "Post chat messages",
};

/** Integration providers currently added to the trigger form. */
export function activeIntegrationProviders(form: TriggerFormValue): IntegrationAccessProvider[] {
  return INTEGRATION_ACCESS_PROVIDERS.flatMap(({ provider }) => {
    if (provider === "github") {
      return (form.githubEnabled ?? form.githubConnection.trim() !== "") ? ["github"] : [];
    }
    return form.tools[provider] === undefined ? [] : [provider];
  });
}

/** Add an integration grant row, auto-selecting the connection when the organization has exactly one. */
export function addIntegrationAccess(
  form: TriggerFormValue,
  provider: IntegrationAccessProvider,
  connections: TriggerSnapshot["connections"],
): TriggerFormValue {
  const matching = connections.filter((connection) => connection.provider === provider);
  const autoConnection = matching.length === 1 ? (matching[0]?.slug ?? "") : "";
  if (provider === "github") {
    return {
      ...form,
      githubEnabled: true,
      githubConnection: form.githubConnection || autoConnection,
      githubDuration: form.githubDuration || DEFAULT_GITHUB_DURATION,
    };
  }
  if (provider === "orbit") {
    const existing = form.tools.orbit ?? EMPTY_ORBIT_TOOL_GRANT;
    return {
      ...form,
      tools: {
        ...form.tools,
        orbit: {
          ...existing,
          connection: existing.connection || autoConnection,
        },
      },
    };
  }
  const existing = form.tools[provider] ?? EMPTY_TOOL_GRANT;
  return {
    ...form,
    tools: {
      ...form.tools,
      [provider]: {
        ...existing,
        connection: existing.connection || autoConnection,
      },
    },
  };
}

/** Remove an integration grant and clear its form values. */
export function removeIntegrationAccess(
  form: TriggerFormValue,
  provider: IntegrationAccessProvider,
): TriggerFormValue {
  if (provider === "github") {
    const { githubEnabled: _removed, ...rest } = form;
    return {
      ...rest,
      githubConnection: "",
      githubRepositories: "",
      githubPermissions: "",
      githubDuration: "",
    };
  }
  const nextTools: TriggerToolsFormValue = {};
  for (const key of channelIntegrationProviders) {
    if (key === provider) continue;
    const grant = form.tools[key];
    if (grant !== undefined) nextTools[key] = grant;
  }
  if (provider !== "orbit" && form.tools.orbit !== undefined) {
    nextTools.orbit = form.tools.orbit;
  }
  return { ...form, tools: nextTools };
}

function connectionControlId(provider: IntegrationAccessProvider): string {
  return provider === "github" ? "trigger-github-connection" : `trigger-tools-${provider}`;
}

/**
 * What the run may reach beyond the daemon: one grant per integration, each scoped to a
 * connection. Nothing is granted until the author adds it.
 */
export function IntegrationAccess({
  organizationSlug,
  form,
  connections,
  errors,
  disabled = false,
  onChange,
}: {
  organizationSlug?: string;
  form: TriggerFormValue;
  connections: TriggerSnapshot["connections"];
  errors: TriggerFieldErrors;
  disabled?: boolean;
  onChange: (value: TriggerFormValue) => void;
}) {
  const active = activeIntegrationProviders(form);
  const pendingFocusId = useRef<string | null>(null);
  const activeSet = new Set<IntegrationAccessProvider>(active);
  const activeProviders = INTEGRATION_ACCESS_PROVIDERS.filter(({ provider }) =>
    activeSet.has(provider),
  );
  const remainingProviders = INTEGRATION_ACCESS_PROVIDERS.filter(
    ({ provider }) => !activeSet.has(provider),
  );

  useEffect(() => {
    if (remainingProviders.length > 0) return undefined;
    const targetId = pendingFocusId.current;
    if (targetId === null) return undefined;
    const element = document.getElementById(targetId);
    if (element === null) return undefined;
    const frame = requestAnimationFrame(() => {
      pendingFocusId.current = null;
      element.focus();
    });
    return () => cancelAnimationFrame(frame);
  }, [active, remainingProviders.length]);

  const handleAdd = (provider: IntegrationAccessProvider) => {
    pendingFocusId.current = connectionControlId(provider);
    onChange(addIntegrationAccess(form, provider, connections));
  };

  const handleRemove = (provider: IntegrationAccessProvider) => {
    onChange(removeIntegrationAccess(form, provider));
  };

  const handleCloseAutoFocus = (event: Event) => {
    const targetId = pendingFocusId.current;
    if (targetId === null) return;
    event.preventDefault();
    pendingFocusId.current = null;
    document.getElementById(targetId)?.focus();
  };

  return (
    <div
      className={
        activeProviders.length === 0
          ? "flex flex-col items-start gap-3 sm:flex-row sm:items-center sm:justify-between"
          : "grid gap-4"
      }
    >
      {activeProviders.length === 0 ? (
        <p className="text-sm text-muted-foreground">No integrations granted</p>
      ) : (
        <div className="grid divide-y divide-border">
          {activeProviders.map((definition) => (
            <IntegrationGrantItem
              key={definition.provider}
              {...(organizationSlug === undefined ? {} : { organizationSlug })}
              definition={definition}
              form={form}
              connections={connections}
              errors={errors}
              disabled={disabled}
              onChange={onChange}
              onRemove={() => handleRemove(definition.provider)}
            />
          ))}
        </div>
      )}
      {remainingProviders.length === 0 ? null : (
        <div className={activeProviders.length === 0 ? "flex shrink-0" : "flex border-t pt-4"}>
          <AddIntegrationMenu
            providers={remainingProviders}
            disabled={disabled}
            onAdd={handleAdd}
            onCloseAutoFocus={handleCloseAutoFocus}
          />
        </div>
      )}
    </div>
  );
}

function AddIntegrationMenu({
  providers,
  disabled,
  onAdd,
  onCloseAutoFocus,
}: {
  providers: readonly IntegrationAccessDefinition[];
  disabled: boolean;
  onAdd: (provider: IntegrationAccessProvider) => void;
  onCloseAutoFocus: (event: Event) => void;
}) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button type="button" variant="outline" size="sm" disabled={disabled}>
          <Plus aria-hidden="true" />
          Add integration
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-48" onCloseAutoFocus={onCloseAutoFocus}>
        {providers.map((item) => (
          <DropdownMenuItem key={item.provider} onSelect={() => onAdd(item.provider)}>
            <ProviderGlyph provider={item.provider} />
            <span>{item.label}</span>
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function IntegrationGrantItem({
  organizationSlug,
  definition,
  form,
  connections,
  errors,
  disabled,
  onChange,
  onRemove,
}: {
  organizationSlug?: string;
  definition: IntegrationAccessDefinition;
  form: TriggerFormValue;
  connections: TriggerSnapshot["connections"];
  errors: TriggerFieldErrors;
  disabled: boolean;
  onChange: (value: TriggerFormValue) => void;
  onRemove: () => void;
}) {
  const headingId = `trigger-access-${definition.provider}-heading`;
  const providerConnections = connections.filter(
    (connection) => connection.provider === definition.provider,
  );
  return (
    <section aria-labelledby={headingId} className="grid min-w-0 gap-4 py-4 first:pt-0 last:pb-0">
      <div className="flex min-w-0 items-center justify-between gap-3">
        <div className="flex min-w-0 items-center gap-3">
          <span
            aria-hidden="true"
            className="flex size-8 shrink-0 items-center justify-center rounded-md border bg-muted text-foreground"
          >
            <ProviderGlyph provider={definition.provider} />
          </span>
          <TwoLine
            primary={<span id={headingId}>{definition.label}</span>}
            secondary={definition.summary}
          />
        </div>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="-mr-2.5"
          disabled={disabled}
          aria-label={`Remove ${definition.label}`}
          onClick={onRemove}
        >
          Remove
        </Button>
      </div>
      <IntegrationGrantFields
        {...(organizationSlug === undefined ? {} : { organizationSlug })}
        definition={definition}
        form={form}
        connections={providerConnections}
        errors={errors}
        disabled={disabled}
        onChange={onChange}
      />
    </section>
  );
}

function IntegrationGrantFields({
  organizationSlug,
  definition,
  form,
  connections,
  errors,
  disabled,
  onChange,
}: {
  organizationSlug?: string;
  definition: IntegrationAccessDefinition;
  form: TriggerFormValue;
  connections: TriggerSnapshot["connections"];
  errors: TriggerFieldErrors;
  disabled: boolean;
  onChange: (value: TriggerFormValue) => void;
}) {
  if (definition.provider === "github") {
    return (
      <GitHubAccessFields
        form={form}
        connections={connections}
        errors={errors}
        disabled={disabled}
        onChange={onChange}
      />
    );
  }
  if (definition.provider === "orbit") {
    return (
      <OrbitToolAccessFields
        {...(organizationSlug === undefined ? {} : { organizationSlug })}
        form={form}
        connections={connections}
        errors={errors}
        disabled={disabled}
        onChange={onChange}
      />
    );
  }
  return (
    <ChannelToolAccessFields
      provider={definition.provider}
      label={definition.label}
      form={form}
      connections={connections}
      errors={errors}
      disabled={disabled}
      onChange={onChange}
    />
  );
}

function connectionFieldDescription(
  label: string,
  connectionCount: number,
  selected: string,
): string | undefined {
  if (connectionCount === 0) return `No ${label} connection in this organization`;
  if (selected.trim() === "") return `Choose a ${label} connection to activate this grant`;
  return undefined;
}

function GitHubAccessFields({
  form,
  connections,
  errors,
  disabled,
  onChange,
}: {
  form: TriggerFormValue;
  connections: TriggerSnapshot["connections"];
  errors: TriggerFieldErrors;
  disabled: boolean;
  onChange: (value: TriggerFormValue) => void;
}) {
  const options = connections.map((connection) => ({
    value: connection.slug,
    label: connection.label,
  }));
  const connectionDescription = connectionFieldDescription(
    "GitHub",
    connections.length,
    form.githubConnection,
  );
  return (
    <div className="grid gap-4">
      <div className="grid gap-4 md:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_9rem]">
        <FormField
          id="trigger-github-connection"
          label="Connection"
          required
          {...(connectionDescription === undefined ? {} : { description: connectionDescription })}
          {...(errors.githubConnection === undefined ? {} : { error: errors.githubConnection })}
        >
          {(control) => (
            <Combobox
              {...control}
              required
              disabled={disabled}
              value={form.githubConnection}
              options={options}
              placeholder="Select a GitHub connection"
              empty="No GitHub connections found"
              onChange={(option) => onChange({ ...form, githubConnection: option.value })}
            />
          )}
        </FormField>
        <FormField
          id="trigger-github-repositories"
          label="Repositories"
          description="Comma-separated owner/repo names"
          kind="text"
          name="githubRepositories"
          placeholder="owner/repo"
          value={form.githubRepositories}
          disabled={disabled}
          onChange={(githubRepositories) => onChange({ ...form, githubRepositories })}
        />
        <FormField
          id="trigger-github-duration"
          label="Token lifetime"
          description="At most 1h"
          kind="text"
          name="githubDuration"
          placeholder="1h"
          value={form.githubDuration}
          disabled={disabled}
          onChange={(githubDuration) => onChange({ ...form, githubDuration })}
        />
      </div>
      <FormField
        id="trigger-github-permissions"
        label="Permissions (JSON)"
        description="Read-only repository contents when blank"
        {...(errors.githubPermissions === undefined ? {} : { error: errors.githubPermissions })}
      >
        {(control) => (
          <Textarea
            {...control}
            name="githubPermissions"
            rows={3}
            spellCheck={false}
            disabled={disabled}
            value={form.githubPermissions}
            placeholder={'{"contents":"write","pull_requests":"write"}'}
            className="font-mono text-xs"
            onChange={(event) => onChange({ ...form, githubPermissions: event.target.value })}
          />
        )}
      </FormField>
    </div>
  );
}

function ChannelToolAccessFields({
  provider,
  label,
  form,
  connections,
  errors,
  disabled,
  onChange,
}: {
  provider: ChannelIntegrationProvider;
  label: string;
  form: TriggerFormValue;
  connections: TriggerSnapshot["connections"];
  errors: TriggerFieldErrors;
  disabled: boolean;
  onChange: (value: TriggerFormValue) => void;
}) {
  const value = form.tools[provider] ?? EMPTY_TOOL_GRANT;
  const id = `trigger-tools-${provider}`;
  const options = connections.map(({ label: connectionLabel, slug }) => ({
    label: connectionLabel,
    value: slug,
  }));
  const update = (patch: Partial<IntegrationToolFormValue>) =>
    onChange({ ...form, tools: { ...form.tools, [provider]: { ...value, ...patch } } });
  const connectionError = errors[`tools.${provider}.connection`];
  const channelsError = errors[`tools.${provider}.channels`];
  const actionsError = errors[`tools.${provider}.actions`];
  const connectionDescription = connectionFieldDescription(
    label,
    connections.length,
    value.connection,
  );
  return (
    <div className="grid gap-4">
      <div className="grid gap-4 md:grid-cols-2">
        <FormField
          id={id}
          label="Connection"
          required
          {...(connectionDescription === undefined ? {} : { description: connectionDescription })}
          {...(connectionError === undefined ? {} : { error: connectionError })}
        >
          {(control) => (
            <Combobox
              {...control}
              required
              disabled={disabled}
              value={value.connection}
              options={options}
              placeholder={`Select a ${label} connection`}
              empty={`No ${label} connections found`}
              onChange={(option) => update({ connection: option.value })}
            />
          )}
        </FormField>
        <FormField
          id={`${id}-channels`}
          label="Channel IDs"
          description={
            provider === "discord"
              ? "Comma-separated channel or forum IDs, whose threads inherit access"
              : "Comma-separated channel IDs"
          }
          kind="text"
          name={`${id}-channels`}
          placeholder={provider === "discord" ? "123456789012345678" : "C01234567"}
          value={value.channels}
          required
          disabled={disabled}
          onChange={(channels) => update({ channels })}
          {...(channelsError === undefined ? {} : { error: channelsError })}
        />
      </div>
      <fieldset className="min-w-0">
        <legend className="mb-2 text-sm text-foreground">Permissions</legend>
        <div className="flex flex-wrap gap-x-6 gap-y-2">
          {integrationActions.map((action) => (
            <CheckboxField
              key={action}
              id={`${id}-${action}`}
              label={TOOL_ACTION_LABELS[action]}
              checked={value.actions.includes(action)}
              disabled={disabled}
              onChange={(checked) =>
                update({
                  actions: checked
                    ? [...value.actions, action]
                    : value.actions.filter((item) => item !== action),
                })
              }
            />
          ))}
        </div>
        {actionsError === undefined ? null : (
          <p role="alert" className="mt-2 text-sm text-destructive">
            Select at least one permission
          </p>
        )}
      </fieldset>
    </div>
  );
}

function orbitProjectOption(project: OrbitProjectSummary): ComboboxOption {
  const label = project.key === null ? project.name : `${project.name} (${project.key})`;
  return {
    value: project.id,
    label,
    identifier: project.id,
    keywords:
      project.key === null ? [project.name, project.id] : [project.name, project.key, project.id],
  };
}

function OrbitToolAccessFields({
  organizationSlug,
  form,
  connections,
  errors,
  disabled,
  onChange,
}: {
  organizationSlug?: string;
  form: TriggerFormValue;
  connections: TriggerSnapshot["connections"];
  errors: TriggerFieldErrors;
  disabled: boolean;
  onChange: (value: TriggerFormValue) => void;
}) {
  const value = form.tools.orbit ?? EMPTY_ORBIT_TOOL_GRANT;
  const id = "trigger-tools-orbit";
  const options = connections.map(({ label: connectionLabel, slug }) => ({
    label: connectionLabel,
    value: slug,
  }));
  const update = (patch: Partial<OrbitToolFormValue>) =>
    onChange({ ...form, tools: { ...form.tools, orbit: { ...value, ...patch } } });
  const connectionError = errors["tools.orbit.connection"];
  const projectsError = errors["tools.orbit.projects"];
  const actionsError = errors["tools.orbit.actions"];
  const projectsRequired = value.actions.includes("read") || value.actions.includes("write");
  const connectionDescription = connectionFieldDescription(
    "Orbit",
    connections.length,
    value.connection,
  );
  return (
    <div className="grid gap-4">
      <div className="grid gap-4 md:grid-cols-2">
        <FormField
          id={id}
          label="Connection"
          required
          {...(connectionDescription === undefined ? {} : { description: connectionDescription })}
          {...(connectionError === undefined ? {} : { error: connectionError })}
        >
          {(control) => (
            <Combobox
              {...control}
              required
              disabled={disabled}
              value={value.connection}
              options={options}
              placeholder="Select an Orbit connection"
              empty="No Orbit connections found"
              onChange={(option) => {
                if (option.value === value.connection) return;
                update({ connection: option.value, projects: [] });
              }}
            />
          )}
        </FormField>
        {organizationSlug === undefined ? (
          <OrbitToolProjectsControl
            id={`${id}-projects`}
            connection={value.connection}
            projects={value.projects}
            options={EMPTY_OPTIONS}
            loading={false}
            required={projectsRequired}
            disabled={disabled}
            {...(projectsError === undefined ? {} : { error: projectsError })}
            onChange={(projects) => update({ projects })}
          />
        ) : (
          <LiveOrbitToolProjectsField
            id={`${id}-projects`}
            organizationSlug={organizationSlug}
            connection={value.connection}
            projects={value.projects}
            required={projectsRequired}
            disabled={disabled}
            {...(projectsError === undefined ? {} : { error: projectsError })}
            onChange={(projects) => update({ projects })}
          />
        )}
      </div>
      <fieldset className="min-w-0">
        <legend className="mb-2 text-sm text-foreground">Permissions</legend>
        <div className="flex flex-wrap gap-x-6 gap-y-2">
          {orbitIntegrationActions.map((action) => (
            <CheckboxField
              key={action}
              id={`${id}-${action}`}
              label={ORBIT_ACTION_LABELS[action]}
              checked={value.actions.includes(action)}
              disabled={disabled}
              onChange={(checked) =>
                update({
                  actions: checked
                    ? [...value.actions, action]
                    : value.actions.filter((item) => item !== action),
                })
              }
            />
          ))}
        </div>
        {actionsError === undefined ? null : (
          <p role="alert" className="mt-2 text-sm text-destructive">
            Select at least one permission
          </p>
        )}
      </fieldset>
    </div>
  );
}

function LiveOrbitToolProjectsField({
  id,
  organizationSlug,
  connection,
  projects,
  required,
  disabled,
  error,
  onChange,
}: {
  id: string;
  organizationSlug: string;
  connection: string;
  projects: readonly string[];
  required: boolean;
  disabled: boolean;
  error?: string;
  onChange: (projects: string[]) => void;
}) {
  const loadWorkspace = useServerFn(orbitWorkspaceOptions);
  const query = useSnapshotQuery({
    queryKey: ["orbit-workspace-options", organizationSlug, connection],
    enabled: connection !== "",
    queryFn: () => loadWorkspace({ data: { organizationSlug, connectionSlug: connection } }),
  });
  const options = useMemo(
    () => (query.data?.projects ?? []).map(orbitProjectOption),
    [query.data?.projects],
  );
  return (
    <div className="grid gap-3">
      <OrbitToolProjectsControl
        id={id}
        connection={connection}
        projects={projects}
        options={options}
        loading={connection !== "" && query.status === "pending"}
        required={required}
        disabled={disabled}
        {...(error === undefined ? {} : { error })}
        onChange={onChange}
      />
      {query.status === "error" ? (
        <FailureAlert
          title="Projects unavailable"
          error={query.error}
          fallback="Hub couldn't load this Orbit workspace's projects."
          onRetry={query.refetch}
        />
      ) : null}
    </div>
  );
}

function OrbitToolProjectsControl({
  id,
  connection,
  projects,
  options,
  loading,
  required,
  disabled,
  error,
  onChange,
}: {
  id: string;
  connection: string;
  projects: readonly string[];
  options: readonly ComboboxOption[];
  loading: boolean;
  required: boolean;
  disabled: boolean;
  error?: string;
  onChange: (projects: string[]) => void;
}) {
  return (
    <FormField
      id={id}
      label="Projects"
      description="Orbit projects this run may read or update. Required for task permissions; leave empty for chat only."
      required={required}
      {...(error === undefined ? {} : { error })}
    >
      {(control) => (
        <MultiCombobox
          {...control}
          values={projects}
          options={options}
          placeholder={connection === "" ? "Select a connection first" : "Select projects"}
          searchPlaceholder="Search projects…"
          empty="No projects found."
          loading={loading}
          disabled={disabled || connection === ""}
          onChange={onChange}
        />
      )}
    </FormField>
  );
}
