#!/usr/bin/env node

import { runCliFromProcess } from '../commands/run-cli-from-process.js';

process.exitCode = await runCliFromProcess();
