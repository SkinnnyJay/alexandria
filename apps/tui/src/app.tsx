/**
 * Minimal Ink TUI: query → search results → optional answer.
 *
 * @packageDocumentation
 */
import { Box, Text, useApp, useInput } from "ink";
import type React from "react";
import { MODE } from "./modes.js";
import type { AppProps } from "./use-session.js";
import { useSession } from "./use-session.js";
import { Notices } from "./views/notices.js";
import { QueryLine } from "./views/query-line.js";
import { AnswerPanel, HitList } from "./views/results.js";

export type { AnswerView, AppProps } from "./use-session.js";

export function App(props: AppProps): React.ReactElement {
  const { exit } = useApp();
  const session = useSession(props);
  const { mode, query, busy, answerView } = session;
  const editing = mode === MODE.input;

  useInput((input, key) => {
    if (busy) return;
    if (input === "q" && !editing) {
      exit();
      return;
    }
    if (key.escape) {
      session.reset();
      return;
    }
    if (mode === MODE.results && input === "a" && query.trim().length > 0) {
      void session.runAnswer();
    }
  });

  return (
    <Box flexDirection="column" padding={1}>
      <Text bold>Alexandria</Text>
      <Text dimColor>Enter search · a answer · Esc edit · q quit</Text>
      <QueryLine
        editing={editing}
        busy={busy}
        query={query}
        onChange={session.setQuery}
        onSubmit={() => {
          void session.runSearch();
        }}
      />
      <Notices status={session.status} error={session.error} />
      {editing ? null : <HitList hits={session.hits} />}
      {mode === MODE.answer && answerView ? (
        <AnswerPanel view={answerView} />
      ) : null}
    </Box>
  );
}
