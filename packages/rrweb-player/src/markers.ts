import Component from './components/TimelineMarkers.svelte';
import { copySelectionTracks, copyTimelineMarkers } from './timeline-markers';

export const markers: {
  Component: typeof Component;
  copySelectionTracks: typeof copySelectionTracks;
  copyTimelineMarkers: typeof copyTimelineMarkers;
} = { Component, copySelectionTracks, copyTimelineMarkers };
