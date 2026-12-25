'use client';

import FlightdeckMark from '@/components/brand/FlightdeckMark';

// The product mark at the top and the bottom of both sidebars. A self-hosted instance
// shows the core's; the hosted build can mark its edition on it.
export default function BrandMark({ className }: { className?: string }) {
  return <FlightdeckMark className={className} />;
}
