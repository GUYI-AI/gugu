import { createScope } from '@gugu/session-wire/util';
import { log } from '@main/lib/logger';
import { abortAppWork } from './app-shutdown';

export const appScope = createScope({ label: 'main', logger: log });
appScope.add(abortAppWork);
