import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedProjectRef } from "@t3tools/contracts/environment";
import { ProjectLabel } from "@t3tools/contracts/projectLabels";
import { formatConjunctionList } from "@t3tools/client-runtime/list-format";
import { resolveProjectLabels } from "@t3tools/client-runtime/state/thread-focus";
import * as Schema from "effect/Schema";
import { useGT, useLocale } from "gt-react";
import { XIcon } from "lucide-react";
import { useId, useState } from "react";

import { useProjectGroupUpdate } from "../hooks/useProjectGroupUpdate";
import type { SidebarProjectSnapshot } from "../sidebarProjectGrouping";
import { useEnvironments } from "../state/environments";
import { useEnvironmentsWithScope } from "../state/session";
import { useLabelChoices } from "../threadFocus";
import { useSettingsProjectGroups } from "./settings/useSettingsProjectGroups";
import { Badge } from "./ui/badge";
import { Input } from "./ui/input";

const isProjectLabel = Schema.is(ProjectLabel);

/** A project's labels across its checkouts, and an edit that saves to every one it can reach. */
export function useProjectLabels(
  group: Pick<SidebarProjectSnapshot, "memberProjects"> | undefined,
) {
  const { environments } = useEnvironments();
  const members = group?.memberProjects ?? [];
  const editableIds = useEnvironmentsWithScope(members, AuthOrchestrationOperateScope);
  const { updateProjectGroup } = useProjectGroupUpdate();
  const environmentById = new Map(
    environments.map((environment) => [environment.environmentId, environment]),
  );
  const supportsLabels = (environmentId: EnvironmentId) =>
    environmentById.get(environmentId)?.serverConfig?.environment.capabilities.projectLabels ===
    true;
  const { labels, writable, differing } = resolveProjectLabels(members, {
    supportsLabels,
    isConnected: (environmentId) =>
      environmentById.get(environmentId)?.connection.phase === "connected",
  });
  return {
    labels,
    supportsLabels,
    supported: members.some((member) => supportsLabels(member.environmentId)),
    canEdit:
      writable.length > 0 && writable.every((member) => editableIds.has(member.environmentId)),
    differingMachines: [
      ...new Set(differing.map((member) => member.environmentLabel ?? member.environmentId)),
    ],
    setLabels: (next: ReadonlyArray<string>) =>
      updateProjectGroup(writable, { labels: next }, "Failed to update project labels"),
  };
}

/** The labels of the project a thread is in; `supported` is about the thread's own machine. */
export function useThreadProjectLabels(projectRef: ScopedProjectRef) {
  const group = useSettingsProjectGroups().find((candidate) =>
    candidate.memberProjects.some(
      (member) =>
        member.environmentId === projectRef.environmentId && member.id === projectRef.projectId,
    ),
  );
  const projectLabels = useProjectLabels(group);
  return {
    ...projectLabels,
    supported: group !== undefined && projectLabels.supportsLabels(projectRef.environmentId),
  };
}

export function ProjectLabelsEditor(props: {
  readonly projectLabels: Pick<
    ReturnType<typeof useProjectLabels>,
    "labels" | "canEdit" | "differingMachines" | "setLabels"
  >;
}) {
  const gt = useGT();
  const locale = useLocale();
  const { labels, canEdit, differingMachines, setLabels } = props.projectLabels;
  const machines = formatConjunctionList(differingMachines, locale);
  return (
    <>
      <LabelsEditor
        owner="project"
        labels={labels}
        disabled={!canEdit}
        onChange={(next) => void setLabels(next)}
      />
      {differingMachines.length > 0 ? (
        <p className="mt-1 text-2xs text-muted-foreground">
          {gt`Labels differ on ${{ machines }} (offline or no label support)`}
        </p>
      ) : null}
    </>
  );
}

export function LabelsEditor(props: {
  readonly labels: ReadonlyArray<string>;
  readonly disabled?: boolean;
  /** Names what the labels belong to, for screen readers: "project" or "thread". */
  readonly owner: string;
  readonly emptyPlaceholder?: string;
  readonly onChange: (labels: ReadonlyArray<string>) => void;
}) {
  const gt = useGT();
  const listId = useId();
  const [draft, setDraft] = useState("");
  const suggestions = useLabelChoices().filter((label) => !props.labels.includes(label));
  const add = () => {
    const label = draft.trim();
    if (!isProjectLabel(label)) return;
    setDraft("");
    if (!props.labels.includes(label)) props.onChange([...props.labels, label]);
  };
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-1">
      {props.labels.map((label) => (
        <Badge key={label} variant="secondary" size="lg">
          {label}
          <button
            type="button"
            aria-label={gt`Remove label ${{ label }}`}
            disabled={props.disabled}
            className="-me-0.5 inline-flex cursor-pointer rounded-sm text-muted-foreground hover:text-foreground disabled:cursor-not-allowed"
            onClick={() => props.onChange(props.labels.filter((other) => other !== label))}
          >
            <XIcon className="size-3" aria-hidden />
          </button>
        </Badge>
      ))}
      <Input
        size="sm"
        className="w-28 min-w-0 flex-1"
        aria-label={props.owner === "thread" ? gt`Add a thread label` : gt`Add a project label`}
        placeholder={
          props.labels.length === 0
            ? (props.emptyPlaceholder ?? gt`Add a label, e.g. work`)
            : gt`Add label`
        }
        disabled={props.disabled}
        list={listId}
        value={draft}
        maxLength={64}
        onValueChange={setDraft}
        onBlur={add}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing) return;
          if (event.key === "Enter" || event.key === ",") {
            event.preventDefault();
            add();
          } else if (event.key === "Backspace" && draft === "" && props.labels.length > 0) {
            props.onChange(props.labels.slice(0, -1));
          }
        }}
      />
      <datalist id={listId}>
        {suggestions.map((label) => (
          <option key={label} value={label} />
        ))}
      </datalist>
    </div>
  );
}
