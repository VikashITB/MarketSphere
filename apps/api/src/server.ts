import { app } from './http/app';
import { env } from './config/env';

const port = Number(process.env.PORT || 3000);
app.listen(port, () => console.log(`MarketSphere API listening on port ${port} in ${env.NODE_ENV} mode`));
