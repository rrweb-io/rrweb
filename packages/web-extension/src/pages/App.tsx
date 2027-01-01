import { Route, Routes } from 'react-router-dom';
import { Box } from '@chakra-ui/react';
import { Configuration } from './Configuration';
import { Header } from './Header';
import { SessionList } from './SessionList';
import Player from './Player';

/** The extension's one full page, which the browser also opens as Options. */
export default function App() {
  return (
    <>
      <Header />
      {/* Fits the player, which is 1024px wide, and its outline. */}
      <Box as="main" maxW="1074px" mx="auto" px="24px" pt="32px" pb="80px">
        <Routes>
          <Route
            path="/"
            element={
              <>
                <SessionList />
                <Configuration />
              </>
            }
          />
          <Route path="session/:sessionId" element={<Player />} />
        </Routes>
      </Box>
    </>
  );
}
