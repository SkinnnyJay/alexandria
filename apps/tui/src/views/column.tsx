import { Box } from "ink";
import type React from "react";

export function Column({
  children,
}: {
  children: React.ReactNode;
}): React.ReactElement {
  return (
    <Box flexDirection="column" marginTop={1}>
      {children}
    </Box>
  );
}
