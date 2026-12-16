import { Box, Text } from "ink";
import TextInput from "ink-text-input";
import type React from "react";

export interface QueryLineProps {
  editing: boolean;
  busy: boolean;
  query: string;
  onChange: (query: string) => void;
  onSubmit: () => void;
}

export function QueryLine({
  editing,
  busy,
  query,
  onChange,
  onSubmit,
}: QueryLineProps): React.ReactElement {
  return (
    <Box marginTop={1}>
      <Text>Query: </Text>
      {editing ? (
        <TextInput
          value={query}
          onChange={onChange}
          onSubmit={onSubmit}
          focus={!busy}
        />
      ) : (
        <Text>{query}</Text>
      )}
    </Box>
  );
}
