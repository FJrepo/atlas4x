import { tourText, type TourMessage } from './tour-text';
import { tourPopulation } from './tour-population';
import { Component, computed, inject, input, output } from '@angular/core';
import { advisorBrief } from '../advisors/advice';
import { AdvisorStatements } from '../advisors/advisor-statements';
import { I18n } from '../core/i18n/i18n';
import { ReleaseState } from '../core/release/release-state';
import { RiesenradEggState } from '../eggs/riesenrad-egg-state';
import { horizonPlace, riesenradCopy } from '../eggs/riesenrad-copy';
import { CABIN_HEIGHT_M } from '../eggs/riesenrad-viewshed';
import { landmarkDisplay } from '../map/landmarks/landmark-display';
import { WonderPicture } from '../wonders/wonder-picture';
import type { FirstTour } from './first-tour';

@Component({
  selector: 'app-tour-story',
  imports: [AdvisorStatements, WonderPicture],
  templateUrl: './tour-story.html',
  styleUrl: './tour-story.scss',
})
export class TourStory {
  readonly tour = input.required<FirstTour>();
  protected readonly i18n = inject(I18n);
  protected readonly population = tourPopulation(() => this.tour().stop() === 5);
  protected text(key: TourMessage) {
    return tourText(key, this.i18n.language());
  }
  protected readonly release = inject(ReleaseState).release;
  protected readonly egg = inject(RiesenradEggState);
  protected readonly view = computed(() => {
    const value = this.egg.state();
    return typeof value === 'object' ? value : null;
  });
  protected readonly model = computed(() => riesenradCopy[this.i18n.language()].method);
  protected readonly viewKey = computed(() => riesenradCopy[this.i18n.language()].highlighted);
  protected readonly cabin = CABIN_HEIGHT_M;
  protected readonly horizonPlace = horizonPlace;
  protected readonly landmarkDisplay = landmarkDisplay;
  readonly all = output<'wonders' | 'advisors'>();
  protected readonly briefs = computed(() => {
    const table = this.population.hasValue() && this.population.value();
    const release = this.release();
    const country = this.i18n.country('AT');
    return table && release
      ? advisorBrief(
          table,
          release.units,
          { kind: 'country', name: country },
          country,
          this.i18n.language(),
        ).filter((b) => b.role === 'people')
      : [];
  });
}
