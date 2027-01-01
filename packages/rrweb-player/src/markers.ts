import Component from './components/TimelineMarkers.svelte';
import { copyTimelineMarkers } from './timeline-markers';

export const markers: {
  Component: typeof Component;
  copyTimelineMarkers: typeof copyTimelineMarkers;
} = { Component, copyTimelineMarkers };
