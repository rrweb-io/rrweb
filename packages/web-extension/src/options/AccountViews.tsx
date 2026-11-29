import type { ReactNode } from 'react';
import {
  Box,
  Button,
  Flex,
  FormControl,
  FormHelperText,
  FormLabel,
  Heading,
  Link,
  Spinner,
  Stack,
  Switch,
  Text,
} from '@chakra-ui/react';
import PageChrome from '~/components/PageChrome';
import { SESSIONS_PAGE } from '~/config';
import type { CloudAccount, SiteMarkers } from '~/types';

/** Firefox has no Cloud, so only the offline lines are shown there. */
export type AccountOffer =
  | { name: 'unavailable' }
  | { name: 'available'; connectUrl: string; signUpUrl: string };

/** The Account page in the page chrome. */
export function AccountPage({ children }: { children: ReactNode }) {
  return (
    <PageChrome current="account">
      <Heading as="h1" fontSize="24px" fontWeight={600} mb="24px">
        Account
      </Heading>
      {children}
    </PageChrome>
  );
}

function Column({ children }: { children: ReactNode }) {
  return (
    <Stack spacing="16px" maxW="420px" align="flex-start">
      {children}
    </Stack>
  );
}

export function SessionListLink() {
  return (
    <Link href={SESSIONS_PAGE} fontSize="14px">
      Open Offline Stored Sessions
    </Link>
  );
}

export function NotConnectedAccount({ offer }: { offer: AccountOffer }) {
  return (
    <Column>
      {offer.name === 'available' && (
        <>
          <Button
            as="a"
            href={offer.connectUrl}
            target="_blank"
            rel="noopener noreferrer"
            variant="signup"
            px="32px"
          >
            Connect your rrweb account
          </Button>
          <Link
            href={offer.signUpUrl}
            target="_blank"
            rel="noopener noreferrer"
          >
            Create a free account
          </Link>
        </>
      )}
      <Text fontSize="13px" color="brand.muted">
        Offline recordings are kept in this browser.
      </Text>
      <SessionListLink />
    </Column>
  );
}

export function ConnectedAccount({
  account,
  connectUrl,
  onDisconnect,
}: {
  account: CloudAccount;
  connectUrl: string;
  onDisconnect: () => void;
}) {
  return (
    <Column>
      <Box>
        <Text fontSize="12px" color="brand.muted" mb="6px">
          Organization
        </Text>
        <Text fontSize="16px" fontWeight={600}>
          {account.orgName}
        </Text>
      </Box>
      <Link href={connectUrl} target="_blank" rel="noopener noreferrer">
        Change organization
      </Link>
      <Button variant="quiet" onClick={onDisconnect}>
        Disconnect
      </Button>
      <SessionListLink />
    </Column>
  );
}

export function AccountLoading({ label }: { label: string }) {
  return (
    <Flex align="center" gap="12px" color="brand.muted">
      <Spinner size="sm" label={label} />
      <Text fontSize="14px">{label}</Text>
    </Flex>
  );
}

/**
 * Whether recordings honour the privacy markers sites put in their pages.
 * Off, the default, leaves marked parts out; the person opts in to record
 * them. `cloud` says whether Cloud recordings exist in this browser.
 */
export function SiteMarkersSetting({
  value,
  save,
  cloud,
  onChange,
}: {
  /**
   * loading: the stored choice is still being read. unavailable: it could
   * not be read, so the switch is not shown as either.
   */
  value: SiteMarkers | 'loading' | 'unavailable';
  /** failed: the last change could not be saved. */
  save: 'idle' | 'failed';
  cloud: boolean;
  onChange: (value: SiteMarkers) => void;
}) {
  return (
    <Box mt="40px" maxW="480px">
      <Heading as="h2" fontSize="18px" fontWeight={600} mb="16px">
        Recording
      </Heading>
      <FormControl display="flex" flexDirection="column" gap="8px">
        <Flex align="center" gap="12px">
          <Switch
            id="record-marked-content"
            isChecked={value === 'ignore'}
            isDisabled={value === 'loading' || value === 'unavailable'}
            aria-describedby="record-marked-content-help record-marked-content-status"
            onChange={(e) => onChange(e.target.checked ? 'ignore' : 'respect')}
          />
          <FormLabel htmlFor="record-marked-content" m={0} fontSize="14px">
            Record content that sites mark as private
          </FormLabel>
        </Flex>
        <FormHelperText
          id="record-marked-content-help"
          fontSize="13px"
          color="brand.muted"
          mt={0}
        >
          Sites can mark parts of a page as private with rrweb's classes:
          rr-block leaves an element out, rr-mask hides its text, and rr-ignore
          stops recording typing in a field, though the field's value can still
          appear when the page is captured. Recordings honour these unless you
          turn this on. A change applies to recordings you start after it.
          {cloud &&
            ' Typed form input in recordings for your organization stays masked either way.'}
        </FormHelperText>
        {/* Says why the switch is disabled, or that a change failed. */}
        <Text id="record-marked-content-status" role="status" fontSize="13px">
          {value === 'loading'
            ? 'Reading the saved choice.'
            : value === 'unavailable'
            ? 'This setting could not be read, so recordings honour the markers.'
            : save === 'failed'
            ? 'The change could not be saved. Try again.'
            : ''}
        </Text>
      </FormControl>
    </Box>
  );
}
