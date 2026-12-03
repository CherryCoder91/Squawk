import { Directive, effect, ElementRef, inject, input } from '@angular/core';

/** Binds a MediaStream to a <video>/<audio> element (Angular can't bind srcObject directly). */
@Directive({ selector: 'video[sqSrcObject], audio[sqSrcObject]' })
export class SrcObject {
  readonly sqSrcObject = input<MediaStream | null>(null);
  private readonly el = inject<ElementRef<HTMLMediaElement>>(ElementRef).nativeElement;

  constructor() {
    effect(() => {
      const stream = this.sqSrcObject();
      if (this.el.srcObject !== stream) this.el.srcObject = stream;
      if (stream) void this.el.play().catch(() => undefined);
    });
  }
}
