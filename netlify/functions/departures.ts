/**
 * Netlify Function (v2): GET /api/departures?station=<globalId>
 * Same logic as the Vite dev middleware. The cache lives per warm function instance.
 */
import { DeparturesProxy, handleRequest } from '../../src/live/proxy-core.ts';

const proxy = new DeparturesProxy();

export default async (req: Request) => handleRequest(proxy, req);

export const config = { path: '/api/departures' };
