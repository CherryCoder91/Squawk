import { roomLayout } from './layout';

describe('roomLayout', () => {
  it('shows messages and the room pane when nobody is publishing video', () => {
    expect(roomLayout(['people', 'chat'])).toEqual(['chat', 'people']);
  });

  it('puts cameras in the big area and pushes the room pane out', () => {
    expect(roomLayout(['chat', 'people', 'video'])).toEqual(['video', 'chat']);
  });

  it('gives screen sharing the big area, then video, hiding everything else', () => {
    expect(roomLayout(['chat', 'people', 'video', 'screen'])).toEqual(['screen', 'video']);
    expect(roomLayout(['chat', 'people', 'screen'])).toEqual(['screen', 'chat']);
  });
});
