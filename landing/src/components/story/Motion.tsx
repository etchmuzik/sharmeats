'use client';

import { useEffect } from 'react';
import { mountStory } from './timeline';

export default function Motion() {
  useEffect(() => mountStory(document.getElementById('story')!), []);
  return null;
}
