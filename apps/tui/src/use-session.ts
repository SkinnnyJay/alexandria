import type { RetrievalHit } from "@alexandria/contracts";
import { errorMessage } from "@alexandria/errors";
import { useState } from "react";
import type { Mode } from "./modes.js";
import { MODE } from "./modes.js";

export interface AnswerView {
  answer: string;
  citations: string[];
  mode: string;
}

export interface AppProps {
  search: (query: string) => Promise<RetrievalHit[]>;
  answer: (question: string) => Promise<AnswerView>;
}

function useSessionState() {
  const [query, setQuery] = useState("");
  const [mode, setMode] = useState<Mode>(MODE.input);
  const [hits, setHits] = useState<RetrievalHit[]>([]);
  const [answerView, setAnswerView] = useState<AnswerView | null>(null);
  const [status, setStatus] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  return {
    query,
    setQuery,
    mode,
    setMode,
    hits,
    setHits,
    answerView,
    setAnswerView,
    status,
    setStatus,
    error,
    setError,
    busy,
    setBusy,
  };
}

type SessionState = ReturnType<typeof useSessionState>;

async function whileBusy(
  state: SessionState,
  status: string,
  work: () => Promise<void>,
): Promise<void> {
  state.setBusy(true);
  state.setStatus(status);
  state.setError(null);
  try {
    await work();
  } catch (e) {
    state.setStatus("");
    state.setError(errorMessage(e));
  } finally {
    state.setBusy(false);
  }
}

function hitSummary(count: number): string {
  return count === 0
    ? "No results."
    : `${count} hit(s). Press a for answer, Esc to edit.`;
}

export function useSession({ search, answer }: AppProps) {
  const state = useSessionState();

  const runAnswer = () =>
    whileBusy(state, "Answering…", async () => {
      state.setAnswerView(await answer(state.query.trim()));
      state.setMode(MODE.answer);
      state.setStatus("");
    });

  const runSearch = async () => {
    const q = state.query.trim();
    if (q.length === 0) return;
    state.setAnswerView(null);
    await whileBusy(state, "Searching…", async () => {
      const results = await search(q);
      state.setHits(results);
      state.setMode(MODE.results);
      state.setStatus(hitSummary(results.length));
    });
  };

  const reset = () => {
    state.setMode(MODE.input);
    state.setAnswerView(null);
    state.setStatus("");
    state.setError(null);
  };

  return { ...state, runAnswer, runSearch, reset };
}
