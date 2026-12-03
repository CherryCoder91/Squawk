import { Component, input } from '@angular/core';

@Component({
  selector: 'sq-brand',
  template: `
    <img class="brand-mascot" src="squawk-head.png" alt="" [style.height.px]="size()" />
    @if (wordmark()) {
      <span class="brand-word" [style.font-size.px]="size() * 0.62">squawk</span>
    }
  `,
  host: { class: 'brand' },
})
export class Brand {
  readonly size = input(40);
  readonly wordmark = input(true);
}
