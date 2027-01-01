import { Box, Flex, Link } from '@chakra-ui/react';
import { config } from '~/config';

/** One of the white logo files, drawn in the text colour. */
function LogoPart({ src, w, h }: { src: string; w: string; h: string }) {
  return (
    <Box
      as="span"
      w={w}
      h={h}
      bg="currentColor"
      sx={{ mask: `url(${src}) center / contain no-repeat` }}
    />
  );
}

export function Header() {
  return (
    <Box as="header" borderBottom="1px solid" borderColor="page.rule">
      <Flex
        maxW="1074px"
        mx="auto"
        px="24px"
        py="12px"
        align="center"
        justify="space-between"
      >
        <Flex align="center" gap="12px" role="img" aria-label="rrweb">
          {/* The glass box around the mark on rrweb.com. */}
          <Flex
            px="10px"
            py="7px"
            borderRadius="14px"
            bg="page.glass"
            border="1px solid"
            borderColor="page.rule"
            boxShadow="inset 0 1px 0 rgba(255,255,255,0.18), inset 0 -1px 0 rgba(255,255,255,0.06), 0 1px 2px rgba(0,0,0,0.15)"
          >
            <LogoPart src="/rrweb-mark.svg" w="13px" h="20px" />
          </Flex>
          <LogoPart src="/rrweb-wordmark.svg" w="60px" h="28px" />
        </Flex>
        {config.cloudEnabled && (
          <Link
            href={config.dashboardUrl}
            isExternal
            fontSize="14px"
            fontWeight={600}
          >
            Dashboard
          </Link>
        )}
      </Flex>
    </Box>
  );
}
