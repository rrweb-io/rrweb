import { Box, type BoxProps } from '@chakra-ui/react';

export function Panel(props: BoxProps) {
  return (
    <Box
      bg="page.surface"
      border="1px solid"
      borderColor="page.rule"
      borderRadius="12px"
      {...props}
    />
  );
}
