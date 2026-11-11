import { createFileRoute, useNavigate } from "@tanstack/react-router";

import { NowPage } from "../components/now/NowPage";

interface NowSearch {
  readonly label?: string;
}

function NowRouteView() {
  const { label } = Route.useSearch();
  const navigate = useNavigate({ from: "/now" });
  return (
    <NowPage
      label={label ?? null}
      onLabelChange={(next) =>
        void navigate({ search: next === null ? {} : { label: next }, replace: true })
      }
    />
  );
}

export const Route = createFileRoute("/_chat/now")({
  validateSearch: (raw: Record<string, unknown>): NowSearch => {
    const label = typeof raw.label === "string" ? raw.label.trim().slice(0, 64) : "";
    return label ? { label } : {};
  },
  component: NowRouteView,
});
