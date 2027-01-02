import {expect,test} from '@playwright/test';
import {existsSync} from 'node:fs';
import {fileURLToPath} from 'node:url';

const site=new URL('../../../playground/site/',import.meta.url);
test.use({channel:'chrome',hasTouch:true});
test.skip(!existsSync(new URL('index.html',site)),'Build the Playground with ./mvnw package first');

for(const [width,height] of [[320,667],[390,844],[1366,768]]){
  test('MRP touchscreen and keys follow the printed MTK face at '+width,async({page})=>{
    await page.setViewportSize({width,height});
    await page.route('https://play.test/**',route=>{
      const path=new URL(route.request().url()).pathname.slice(1)||'index.html';
      return route.fulfill({path:fileURLToPath(new URL(path,site))});
    });
    await page.goto('https://play.test/');
    await page.locator('.color-mrp .platform-demo').click();
    const phone=page.locator('[data-state="running"] [data-handset="mtk"]');
    await expect(phone).toBeVisible();
    // The page header can put the last keypad row below the fold. Hit-test
    // the entire printed face in viewport coordinates at native LCD scale.
    await phone.evaluate(el=>el.scrollIntoView({block:'center',behavior:'instant'}));
    await expect(phone).toBeInViewport({ratio:0.99});
    const hits=await phone.evaluate(el=>{
      const box=el.getBoundingClientRect();
      // Coordinates are in the original 480 × 872 image, independent of the CSS grid.
      return [[196,567],[196,521],[196,606],[151,569],[242,569],[54,535],[320,533],[196,690],[90,650],[300,793]]
        .map(([x,y])=>document.elementFromPoint(box.x+box.width*x/480,box.y+box.height*y/872)
          ?.closest('[data-contact]')?.getAttribute('data-contact'));
    });
    expect(hits).toEqual(['Enter','ArrowUp','ArrowDown','ArrowLeft','ArrowRight','SoftLeft','SoftRight','5','1','#']);
    const screen=phone.locator('canvas');
    const pixels=()=>screen.evaluate(canvas=>canvas.toDataURL());
    await expect(screen).toBeVisible();
    const before=await pixels();
    await phone.locator('[data-contact="Enter"]').tap();
    await expect.poll(pixels).not.toBe(before);
    await page.locator('.bench-switch [href="#java"]').click();
    await expect(page.locator('[data-handset="5310"]')).toBeVisible();
  });
}
