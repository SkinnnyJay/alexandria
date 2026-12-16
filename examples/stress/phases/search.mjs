import { join } from "node:path";
import { COMMAND, CONCURRENCY, DOCS, QUOTE } from "../lib/config.mjs";
import {
  buriedMarker,
  intakeArgs,
  makeDoc,
  stressMarker,
  writeDoc,
} from "../lib/docs.mjs";
import { check, phase, timed } from "../lib/report.mjs";
import { pool } from "../lib/shell.mjs";

const TOP_K = "5";
const CONCURRENT_TOP_K = "3";
/** Samples sit at the start, each third, and the end of the corpus. */
const SAMPLE_SPREAD = 3;

const searchArgs = (marker, topK = TOP_K) => [
  COMMAND.search,
  marker,
  "-k",
  topK,
];

function sampleIndexes() {
  const third = Math.floor(DOCS / SAMPLE_SPREAD);
  const twoThirds = Math.floor((DOCS * (SAMPLE_SPREAD - 1)) / SAMPLE_SPREAD);
  return [0, third, twoThirds, DOCS - 1].filter(
    (i, p, a) => i >= 0 && i < DOCS && a.indexOf(i) === p,
  );
}

/** Returns which sampled markers were findable, for comparison after a rebuild. */
export async function searchCorrectness({ run }) {
  phase("Phase 3 — search correctness");
  const sampled = sampleIndexes();
  const baseline = new Map();
  await timed("search (sampled)", async () => {
    for (const i of sampled) {
      const marker = stressMarker(i);
      const out = await run(searchArgs(marker));
      baseline.set(marker, out.includes(marker));
    }
  });
  const found = [...baseline.values()].filter(Boolean).length;
  check(
    `every sampled marker is findable (${found}/${sampled.length})`,
    [...baseline.values()].every(Boolean),
  );

  let buriedFound = 0;
  for (const i of sampled) {
    const buried = buriedMarker(i);
    if ((await run(searchArgs(buried))).includes(buried)) buriedFound++;
  }
  check(
    `content past the first sentence is findable too (${buriedFound}/${sampled.length})`,
    buriedFound === sampled.length,
  );
  return { sampled, baseline };
}

export async function readsDuringWrite({ run, docsDir }, sampled) {
  phase("Phase 4 — concurrent reads during a write");
  const extraDoc = join(docsDir, "concurrent.txt");
  writeDoc(extraDoc, makeDoc(DOCS + 1));
  const outcome = await timed("reads during write", async () => {
    const writer = run(intakeArgs(extraDoc)).then(
      (v) => ({ ok: true, v }),
      (e) => ({ ok: false, e }),
    );
    const readers = await pool(
      sampled.map((i) => async () => {
        const marker = stressMarker(i);
        const out = await run(searchArgs(marker, CONCURRENT_TOP_K));
        return out.includes(marker);
      }),
      CONCURRENCY,
    );
    return { readers, write: await writer };
  });
  check(
    `every concurrent read returned its own marker ` +
      `(${outcome.readers.filter(Boolean).length}/${sampled.length})`,
    outcome.readers.every(Boolean),
  );
  check(
    "the interleaved write also succeeded",
    outcome.write.ok,
    String(outcome.write.e ?? "").slice(0, QUOTE),
  );
}

export async function searchResultsMatch({ run }, baseline) {
  let identical = true;
  let found = 0;
  for (const [marker, wasFound] of baseline) {
    const out = await run(searchArgs(marker));
    const nowFound = out.includes(marker);
    if (nowFound !== wasFound) identical = false;
    if (nowFound) found++;
  }
  check("search results identical after rebuild from Git", identical);
  check(
    `markers still findable from a rebuilt index (${found}/${baseline.size})`,
    found === baseline.size && baseline.size > 0,
  );
}
