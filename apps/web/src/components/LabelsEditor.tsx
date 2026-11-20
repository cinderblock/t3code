import {
  AuthOrchestrationOperateScope,
  ProjectLabel,
  type ScopedProjectRef,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { useGT } from "gt-react";
import { XIcon } from "lucide-react";
import { useId, useState } from "react";

import { useProjectGroupUpdate } from "../hooks/useProjectGroupUpdate";
import type { SidebarProjectSnapshot } from "../sidebarProjectGrouping";
import { useServerConfigs } from "../state/entities";
import { useEnvironmentsWithScope } from "../state/session";
import { useLabelChoices } from "../threadFocus";
import { useSettingsProjectGroups } from "./settings/useSettingsProjectGroups";
import { Badge } from "./ui/badge";
import { Input } from "./ui/input";

const isProjectLabel = Schema.is(ProjectLabel);

/** Labels of every checkout in the group, first-seen order; the editor writes them to all. */
export function projectGroupLabels(group: Pick<SidebarProjectSnapshot, "memberProjects">) {
  return [...new Set(group.memberProjects.flatMap((member) => member.labels ?? []))];
}

/** The project group a project belongs to, and whether its labels can change here. */
export function useProjectGroupLabels(projectRef: ScopedProjectRef | null) {
  const groups = useSettingsProjectGroups();
  const serverConfigs = useServerConfigs();
  const group =
    projectRef === null
      ? undefined
      : groups.find((candidate) =>
          candidate.memberProjects.some(
            (member) =>
              member.environmentId === projectRef.environmentId &&
              member.id === projectRef.projectId,
          ),
        );
  const members = group?.memberProjects ?? [];
  const editableIds = useEnvironmentsWithScope(members, AuthOrchestrationOperateScope);
  const { updateProjectGroup } = useProjectGroupUpdate();
  const supported =
    members.length > 0 &&
    members.every(
      (member) =>
        serverConfigs.get(member.environmentId)?.environment.capabilities.projectLabels === true,
    );
  return {
    group,
    labels: group === undefined ? [] : projectGroupLabels(group),
    supported,
    canEdit: supported && members.every((member) => editableIds.has(member.environmentId)),
    setLabels: (labels: ReadonlyArray<string>) =>
      group === undefined
        ? undefined
        : updateProjectGroup(group.memberProjects, { labels }, "Failed to update project labels"),
  };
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
            aria-label={gt("Remove label {label}", { label })}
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
        aria-label={props.owner === "thread" ? gt("Add a thread label") : gt("Add a project label")}
        placeholder={
          props.labels.length === 0
            ? (props.emptyPlaceholder ?? gt("Add a label, e.g. work"))
            : gt("Add label")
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
