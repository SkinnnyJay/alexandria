export const MODE = {
  input: "input",
  results: "results",
  answer: "answer",
} as const;

export type Mode = (typeof MODE)[keyof typeof MODE];
