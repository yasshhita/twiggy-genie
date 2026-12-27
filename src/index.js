import express from 'express'; // Vercel looks for this import to recognise an Express app
import { app } from './app.js';
import { config } from './config.js';

const root = express();
root.set('trust proxy', 1);
root.use(app);

if (!process.env.VERCEL) root.listen(config.port, () => console.log(`Twiggy is running on http://localhost:${config.port}`));

export default root;
