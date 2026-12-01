/* oxlint-disable eslint-plugin-react-perf/jsx-no-new-function-as-prop -- event controls bind their own configuration */
import { useServerFn } from "@tanstack/react-start";
import { useMemo } from "react";

import { MultiCombobox, type ComboboxOption } from "../components/app/combobox.js";
import { FailureAlert } from "../components/app/failure-alert.js";
import { CheckboxField } from "../components/app/checkbox-field.js";
import { FormField } from "../components/app/form-field.js";
import { useSnapshotQuery } from "../queries/index.js";
import { eventDefinition, type QualifierKey } from "./configuration/events.js";
import type { TriggerFieldErrors, TriggerFormValue } from "./configuration/editor.js";
import {
  hasChannelPicker,
  isChatFormEvent,
  isReactionEvent,
} from "./configuration/chat-filters.js";
import type { DiscordChannelSummary } from "../providers/discord/client.js";
import { discordChannels } from "./functions.js";
import { ScheduleFields } from "./schedule/fields.js";

const EVERY_CHANNEL: readonly string[] = [];

/** Source-specific controls live behind the event form boundary. */
export function EventFields({
  organizationSlug,
  value,
  errors,
  onChange,
}: {
  organizationSlug: string;
  value: TriggerFormValue;
  errors: TriggerFieldErrors;
  onChange: (value: TriggerFormValue) => void;
}) {
  const updateQualifier = (key: QualifierKey, next: string) =>
    onChange({ ...value, qualifiers: { ...value.qualifiers, [key]: next } });
  return (
    <>
      <ScheduleFields
        event={value.event}
        value={value.recurrence}
        error={errors.recurrence}
        onChange={(recurrence) => onChange({ ...value, recurrence })}
      />
      {isReactionEvent(value.event) ? (
        <FormField
          id="trigger-chat-emojis"
          name="emojis"
          label="Emojis"
          description={
            value.event.startsWith("telegram.")
              ? "Reactions that start a run, separated by spaces or commas. Telegram sends reactions only to a bot that is a group administrator. Reactions from bots are ignored."
              : "Reactions that start a run, separated by spaces or commas: a Unicode emoji, or a custom emoji's name or ID. Reactions from bots, Hub's own included, are ignored."
          }
          kind="text"
          placeholder="🤖"
          value={value.emojis ?? ""}
          onChange={(emojis) => {
            const { emojis: _previous, ...rest } = value;
            onChange(emojis === "" ? rest : { ...rest, emojis });
          }}
          required
          {...(errors.emojis === undefined ? {} : { error: errors.emojis })}
        />
      ) : null}
      {hasChannelPicker(value.event) ? (
        <DiscordChannelField
          organizationSlug={organizationSlug}
          connection={value.connection}
          channels={value.channels ?? EVERY_CHANNEL}
          onChange={(channels) => {
            const { channels: _previous, ...rest } = value;
            onChange(channels.length === 0 ? rest : { ...rest, channels });
          }}
        />
      ) : null}
      {isChatFormEvent(value.event) ? (
        <CheckboxField
          id="trigger-chat-thread-messages"
          label={
            value.event.startsWith("telegram.")
              ? "Continue in replies and topics without a mention"
              : "Continue in threads without a mention"
          }
          description={threadMessagesDescription(value.event)}
          checked={value.threadMessages === true}
          onChange={(checked) => {
            const { threadMessages: _previous, ...rest } = value;
            onChange(checked ? { ...rest, threadMessages: true } : rest);
          }}
        />
      ) : null}
      {eventDefinition(value.event).qualifiers.map((qualifier) => {
        const error = errors[`qualifiers.${qualifier.key}`];
        return (
          <FormField
            key={qualifier.key}
            id={`trigger-qualifier-${qualifier.key}`}
            name={qualifier.key}
            label={qualifier.label}
            description={qualifier.description}
            kind="text"
            value={value.qualifiers[qualifier.key] ?? ""}
            onChange={(next) => updateQualifier(qualifier.key, next)}
            required={qualifier.required}
            {...(error === undefined ? {} : { error })}
          />
        );
      })}
    </>
  );
}

function threadMessagesDescription(event: string): string {
  if (event.startsWith("telegram.")) {
    return "In a reply chain or topic this trigger's agent is working in, any message from an allowed user continues that agent. In a group, Telegram sends such messages only to an administrator bot or one with privacy mode off.";
  }
  if (event.startsWith("orbit.")) {
    return "In an Orbit thread this trigger's agent is working in, any message from an allowed user continues that agent. Elsewhere a message still has to mention the bot.";
  }
  return "In a thread this trigger's agent is working in, any message from an allowed user continues that agent. Elsewhere a message still has to mention the bot.";
}

/** A channel reads as Discord shows it, under its category, and is found by name, category, or ID. */
function channelOption(channel: DiscordChannelSummary): ComboboxOption {
  const option: ComboboxOption = {
    value: channel.id,
    label: `#${channel.name}`,
    keywords: [channel.name, channel.id],
  };
  if (channel.category !== null) {
    option.detail = channel.category;
    option.keywords = [channel.name, channel.id, channel.category];
  }
  return option;
}

/** The channels a Discord mention must arrive in, picked by name from the connected server. */
function DiscordChannelField({
  organizationSlug,
  connection,
  channels,
  onChange,
}: {
  organizationSlug: string;
  connection: string;
  channels: readonly string[];
  onChange: (channels: string[]) => void;
}) {
  const load = useServerFn(discordChannels);
  const query = useSnapshotQuery({
    queryKey: ["discord-channels", organizationSlug, connection],
    enabled: connection !== "",
    queryFn: () => load({ data: { organizationSlug, connectionSlug: connection } }),
  });
  const options = useMemo(() => (query.data ?? []).map(channelOption), [query.data]);
  return (
    <>
      <FormField
        id="trigger-discord-channels"
        label="Channels"
        description="Only mentions in these channels, or in threads under them, start a run. Leave empty to listen in every channel."
      >
        {(control) => (
          <MultiCombobox
            {...control}
            values={channels}
            options={options}
            placeholder={connection === "" ? "Select a connection first" : "Every channel"}
            searchPlaceholder="Search channels…"
            empty="No channels found."
            loading={connection !== "" && query.status === "pending"}
            disabled={connection === ""}
            onChange={onChange}
          />
        )}
      </FormField>
      {query.status === "error" ? (
        <FailureAlert
          title="Channels unavailable"
          error={query.error}
          fallback="Hub couldn't load this Discord server's channels."
          onRetry={query.refetch}
        />
      ) : null}
    </>
  );
}
