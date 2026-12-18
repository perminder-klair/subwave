// Admin-gated music-library management surface. Route order stays explicit.
import express from 'express';
import { router as browseRoutes } from './library/browse.js';
import { router as catalogueRoutes } from './library/catalogue.js';
import { router as scenesRoutes } from './library/scenes.js';
import { router as observatoryRoutes } from './library/observatory.js';
import { router as maintenanceRoutes } from './library/maintenance.js';
import { router as blocklistRoutes } from './library/blocklist.js';
import { router as eraRoutes } from './library/era.js';
import { router as previewRoutes } from './library/preview.js';
import { router as downloadRoutes } from './library/download.js';
import { router as mixesRoutes } from './library/mixes.js';
import { router as peaksRoutes } from './library/peaks.js';
import { router as dbMaintenanceRoutes } from './library/db-maintenance.js';

export const router = express.Router();
router.use(browseRoutes);
router.use(catalogueRoutes);
router.use(scenesRoutes);
router.use(observatoryRoutes);
router.use(maintenanceRoutes);
router.use(blocklistRoutes);
router.use(eraRoutes);
router.use(previewRoutes);
router.use(downloadRoutes);
router.use(mixesRoutes);
router.use(peaksRoutes);
router.use(dbMaintenanceRoutes);
