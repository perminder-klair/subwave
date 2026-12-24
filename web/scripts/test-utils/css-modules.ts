// Lets a test render a component that imports a CSS module: Node has no loader
// for one, so each reads as an empty class map. Import it before the component.
import { createRequire } from 'node:module';

createRequire(import.meta.url).extensions['.css'] = (module) => { module.exports = {}; };
