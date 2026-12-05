import { createTaskLogger } from '../../../foundation/lib/logger';
import { getLogFileDestination } from './file-logger';

export const log = createTaskLogger(getLogFileDestination());
