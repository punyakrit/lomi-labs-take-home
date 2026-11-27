import { DOCUMENT_TYPES } from '@lomi/core';
import { z } from 'zod';

export const documentTypeSchema = z.enum(DOCUMENT_TYPES);
