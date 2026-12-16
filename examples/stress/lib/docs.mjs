import { writeFileSync } from "node:fs";
import { COMMAND, ENCODING } from "./config.mjs";

const TOPICS = [
  "photosynthesis",
  "cryptography",
  "metallurgy",
  "cartography",
  "seismology",
  "linguistics",
  "hydrodynamics",
  "entomology",
  "archaeology",
  "thermodynamics",
];

const FILLER_PARAGRAPHS = 12;
const ID_DIGITS = 4;
const PATCH_ID = "(kp_[0-9A-HJKMNP-TV-Z]{26})";

export const PATCH_ID_RE = new RegExp(`Patch created: ${PATCH_ID}`);
export const DELETE_PATCH_RE = new RegExp(`Delete patch staged: ${PATCH_ID}`);
export const ANY_PATCH_ID_RE = new RegExp(PATCH_ID);
export const ALL_PATCH_IDS_RE = new RegExp(PATCH_ID, "g");

export const padded = (i) => String(i).padStart(ID_DIGITS, "0");
export const stressMarker = (i) => `stressmarker${padded(i)}`;
export const buriedMarker = (i) => `buriedmarker${padded(i)}`;

export function writeDoc(path, text) {
  writeFileSync(path, text, ENCODING);
}

export function makeDoc(i) {
  const topic = TOPICS[i % TOPICS.length];
  const marker = stressMarker(i);
  const filler = Array.from(
    { length: FILLER_PARAGRAPHS },
    (_, p) =>
      `Paragraph ${p} concerning ${topic}. The study of ${topic} informs how ` +
      `practitioners reason about structure, evidence, and revision over time. ` +
      `Records are kept so later readers can reconstruct the argument.`,
  ).join("\n\n");
  return (
    `Notes on ${topic}, record ${marker}.\n\n` +
    `${filler}\n\nThe deep detail is tagged ${buriedMarker(i)} for retrieval.\n\n` +
    `Canonical marker: ${marker}.\n`
  );
}

export function intakeArgs(path) {
  return [COMMAND.intake, path, "--trust", "standard"];
}
