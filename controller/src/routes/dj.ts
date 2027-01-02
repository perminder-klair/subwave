// Admin-gated DJ command center behind /admin/dash. This file is only the mount
// table; the handlers live in ./dj/, one module per concern.
import express from 'express';
import { router as onAirRoutes } from './dj/on-air.js';
import { router as queueRoutes } from './dj/queue.js';
import { router as skillRoutes } from './dj/skills.js';

export const router = express.Router();

// Paths are disjoint, so mount order is readability only.
router.use(onAirRoutes);
router.use(queueRoutes);
router.use(skillRoutes);
