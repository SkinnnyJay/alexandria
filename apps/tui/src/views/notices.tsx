import { Box, Text } from "ink";
import type React from "react";

export function Notices({
  status,
  error,
}: {
  status: string;
  error: string | null;
}): React.ReactElement {
  return (
    <>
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
    </>
  );
}
