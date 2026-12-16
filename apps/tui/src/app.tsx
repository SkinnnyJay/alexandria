/**
 * Minimal Ink TUI: query → search results → optional answer.
 *
 * @packageDocumentation
 */
import type React from "react";
import { useState } from "react";
import { Box, Text, useApp, useInput } from "ink";
import TextInput from "ink-text-input";
import type { RetrievalHit } from "@alexandria/contracts";

export interface AnswerView {
  answer: string;
  citations: string[];
  mode: string;
}

export interface AppProps {
  search: (query: string) => Promise<RetrievalHit[]>;
  answer: (question: string) => Promise<AnswerView>;
}

type Mode = "input" | "results" | "answer";

export function App({ search, answer }: AppProps): React.ReactElement {
  const { exit } = useApp();
  const [query, setQuery] = useState("");
  const [mode, setMode] = useState<Mode>("input");
  const [hits, setHits] = useState<RetrievalHit[]>([]);
  const [answerView, setAnswerView] = useState<AnswerView | null>(null);
  const [status, setStatus] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useInput((input, key) => {
    if (busy) return;
    if (input === "q" && mode !== "input") {
      exit();
      return;
    }
    if (key.escape) {
      setMode("input");
      setAnswerView(null);
      setStatus("");
      setError(null);
      return;
    }
    if (mode === "results" && input === "a" && query.trim().length > 0) {
      void (async () => {
        setBusy(true);
        setStatus("Answering…");
        setError(null);
        try {
          const view = await answer(query.trim());
          setAnswerView(view);
          setMode("answer");
          setStatus("");
        } catch (e) {
          setStatus("");
          setError(e instanceof Error ? e.message : String(e));
        } finally {
          setBusy(false);
        }
      })();
    }
  });

  const runSearch = async () => {
    const q = query.trim();
    if (q.length === 0) return;
    setBusy(true);
    setStatus("Searching…");
    setError(null);
    setAnswerView(null);
    try {
      const results = await search(q);
      setHits(results);
      setMode("results");
      setStatus(
        results.length === 0
          ? "No results."
          : `${results.length} hit(s). Press a for answer, Esc to edit.`,
      );
    } catch (e) {
      setStatus("");
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Box flexDirection="column" padding={1}>
      <Text bold>Alexandria</Text>
      <Text dimColor>Enter search · a answer · Esc edit · q quit</Text>
      <Box marginTop={1}>
        <Text>Query: </Text>
        {mode === "input" ? (
          <TextInput
            value={query}
            onChange={setQuery}
            onSubmit={() => {
              void runSearch();
            }}
            focus={!busy}
          />
        ) : (
          <Text>{query}</Text>
        )}
      </Box>
      {status.length > 0 ? (
        <Box marginTop={1}>
          <Text dimColor>{status}</Text>
        </Box>
      ) : null}
      {error !== null ? (
        <Box marginTop={1}>
          <Text color="red">✗ {error}</Text>
        </Box>
      ) : null}
      {mode === "results" || mode === "answer" ? (
        <Box flexDirection="column" marginTop={1}>
          {hits.map((hit, i) => (
            <Text key={`${hit.vaultPath}-${i}`}>
              [{hit.score.toFixed(3)}] {hit.title} — {hit.vaultPath}
            </Text>
          ))}
        </Box>
      ) : null}
      {mode === "answer" && answerView ? (
        <Box flexDirection="column" marginTop={1}>
          <Text bold>Answer ({answerView.mode})</Text>
          <Text>{answerView.answer}</Text>
          {answerView.citations.length > 0 ? (
            <Box flexDirection="column" marginTop={1}>
              <Text dimColor>Citations</Text>
              {answerView.citations.map((c) => (
                <Text key={c} dimColor>
                  {c}
                </Text>
              ))}
            </Box>
          ) : null}
        </Box>
      ) : null}
    </Box>
  );
}
