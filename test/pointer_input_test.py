import json
import pathlib
import shutil
import subprocess
import tempfile
import unittest

ROOT=pathlib.Path(__file__).resolve().parents[1]

class PointerInputTests(unittest.TestCase):
    def test_native_sdl_protocol_scaling_touch_deduplication_and_wheel(self):
        if not shutil.which('cc') or not shutil.which('pkg-config'):
            self.skipTest('C compiler and SDL2 development headers required')
        flags=subprocess.run(['pkg-config','--cflags','--libs','sdl2'],capture_output=True,text=True)
        if flags.returncode:
            private_headers=ROOT/'build/deps/sdl2/usr/include/SDL2'
            if not (private_headers/'SDL.h').is_file():
                self.skipTest('SDL2 development headers required')
            compiler_flags=['-I',str(private_headers),'-Wl,-l:libSDL2-2.0.so.0']
        else:
            compiler_flags=flags.stdout.split()
        source=r'''
#include <SDL.h>
#include "pointer_input.h"
int main(void){
 NtvPointerInput p={0};SDL_Event e;SDL_zero(e);
 e.type=SDL_FINGERDOWN;e.tfinger.touchId=SDL_MOUSE_TOUCHID;e.tfinger.fingerId=9;e.tfinger.x=.5;e.tfinger.y=.5;ntv_pointer_event(&p,&e,1600,1000,0,0,0,stdout);SDL_zero(e);
 e.type=SDL_FINGERDOWN;e.tfinger.fingerId=1;e.tfinger.x=.25;e.tfinger.y=.5;ntv_pointer_event(&p,&e,1600,1000,0,0,0,stdout);
 e.type=SDL_FINGERMOTION;e.tfinger.fingerId=2;ntv_pointer_event(&p,&e,1600,1000,0,0,0,stdout);
 e.type=SDL_MOUSEBUTTONDOWN;e.button.which=SDL_TOUCH_MOUSEID;e.button.button=SDL_BUTTON_LEFT;ntv_pointer_event(&p,&e,1600,1000,0,0,0,stdout);
 SDL_zero(e);e.type=SDL_FINGERMOTION;e.tfinger.fingerId=1;e.tfinger.x=.5;e.tfinger.y=.75;ntv_pointer_event(&p,&e,1600,1000,0,0,0,stdout);
 e.type=SDL_FINGERUP;ntv_pointer_event(&p,&e,1600,1000,0,0,0,stdout);
 SDL_zero(e);e.type=SDL_MOUSEBUTTONDOWN;e.button.button=SDL_BUTTON_LEFT;e.button.x=800;e.button.y=500;ntv_pointer_event(&p,&e,1600,1000,0,0,0,stdout);
 e.type=SDL_MOUSEBUTTONUP;ntv_pointer_event(&p,&e,1600,1000,0,0,0,stdout);
 SDL_zero(e);e.type=SDL_MOUSEWHEEL;e.wheel.x=1;e.wheel.y=0;e.wheel.direction=SDL_MOUSEWHEEL_FLIPPED;
#if SDL_VERSION_ATLEAST(2,0,18)
 e.wheel.preciseX=1.25;e.wheel.preciseY=0;
#endif
 ntv_pointer_event(&p,&e,1600,1000,800,500,0,stdout);
 SDL_zero(e);e.type=SDL_FINGERDOWN;e.tfinger.fingerId=3;e.tfinger.x=.5;e.tfinger.y=.5;ntv_pointer_event(&p,&e,1600,1000,0,0,0,stdout);
 SDL_zero(e);e.type=SDL_WINDOWEVENT;e.window.event=SDL_WINDOWEVENT_FOCUS_LOST;ntv_pointer_event(&p,&e,1600,1000,0,0,0,stdout);
 return 0;
}'''
        with tempfile.TemporaryDirectory(prefix='netflix-pointer-test-') as tmp:
            file=pathlib.Path(tmp)/'pointer.c';binary=pathlib.Path(tmp)/'pointer';file.write_text(source)
            result=subprocess.run(['cc','-std=c11','-I',str(ROOT/'src/native'),str(file),*compiler_flags,'-lm','-o',str(binary)],capture_output=True,text=True)
            self.assertEqual(result.returncode,0,result.stderr)
            result=subprocess.run([str(binary)],capture_output=True,text=True)
        self.assertEqual(result.returncode,0)
        lines=result.stdout.splitlines()
        self.assertEqual(lines[:3],['TOUCH start 0.250000 0.500000','TOUCH move 0.500000 0.750000','TOUCH end 0.500000 0.750000'])
        self.assertEqual(lines[3:5],['MOUSE press 0.500000 0.500000 0 1','MOUSE release 0.500000 0.500000 0 0'])
        wheel=lines[5].split();self.assertEqual(wheel[:3],['WHEEL','0.500000','0.500000']);self.assertLess(float(wheel[3]),0);self.assertEqual(float(wheel[4]),0)
        self.assertEqual(lines[-2:],['TOUCH cancel 0.500000 0.500000','MOUSE cancel 0 0 0 0'])

if __name__=='__main__':unittest.main()
