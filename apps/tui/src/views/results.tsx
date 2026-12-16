import type { RetrievalHit } from "@alexandria/contracts";
import { Text } from "ink";
import type React from "react";
import type { AnswerView } from "../use-session.js";
import { Column } from "./column.js";

const SCORE_DECIMALS = 3;

export function HitList({
  hits,
}: {
  hits: RetrievalHit[];
}): React.ReactElement {
  return (
    <Column>
      {hits.map((hit) => (
        <Text key={hit.pageId}>
          [{hit.score.toFixed(SCORE_DECIMALS)}] {hit.title} — {hit.vaultPath}
        </Text>
      ))}
    </Column>
  );
}

export function AnswerPanel({
  view,
}: {
  view: AnswerView;
}): React.ReactElement {
  return (
    <Column>
      <Text bold>Answer ({view.mode})</Text>
      <Text>{view.answer}</Text>
      {view.citations.length > 0 ? (
        <Column>
          <Text dimColor>Citations</Text>
          {view.citations.map((c) => (
            <Text key={c} dimColor>
              {c}
            </Text>
          ))}
        </Column>
      ) : null}
    </Column>
  );
}
