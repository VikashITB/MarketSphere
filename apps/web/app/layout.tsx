import type { Metadata } from 'next';
import './globals.css';
import { Providers } from '@/components/Providers';
import { Nav } from '@/components/Nav';

export const metadata: Metadata = { title: 'MarketSphere | Thoughtful marketplace shopping', description: 'A multi-vendor marketplace demo.' };
export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) { return <html lang="en"><body><Providers><Nav />{children}</Providers></body></html>; }
