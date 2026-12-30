"""Draw the second set of 30 local reactions. Run with Python 3.10+ and Pillow."""
from math import cos, sin, pi, tau
from pathlib import Path
from PIL import Image, ImageDraw

OUT = Path(__file__).resolve().parents[1] / 'src/views/message-gifs'
S = 3
Y, O, R, P, G, B, V, W = '#ffdc69 #ffab46 #ff6888 #ffaac9 #45e9bf #70d4ff #dba4ff #fff3dd'.split()
INK = '#152139'
PALETTES = [
    ('#193052', Y, B), ('#4c2928', O, Y), ('#411a34', R, P),
    ('#361e50', V, G), ('#113b40', G, Y), ('#302554', B, V),
]
SETS = ['lol thinking sleepy cool', 'applause party fire trophy rocket',
        'hug kiss flowers hearts letter', 'listening dance equalizer vinyl mic',
        'rainbow rain moon wave sprout', 'hello coffee busy idea oops thanks']


def polar(x, y, radius, a):
    return x + radius*cos(a), y + radius*sin(a)


def frame(name, palette, frame_no):
    bg, main, alt = palette
    img = Image.new('RGB', (224*S, 152*S), bg)
    d = ImageDraw.Draw(img)
    t = frame_no/16
    a = tau*t
    s, c = sin(a), cos(a)
    y = 76+5*s

    def ellipse(x, y, rx, ry, color):
        d.ellipse(((x-rx)*S, (y-ry)*S, (x+rx)*S, (y+ry)*S), color)

    def dot(x, y, r, color):
        ellipse(x, y, r, r, color)

    def box(x, y, w, h, r, color):
        d.rounded_rectangle((x*S, y*S, (x+w)*S, (y+h)*S), r*S, color)

    def poly(color, *points):
        d.polygon([(x*S, y*S) for x, y in points], color)

    def line(color, width, *points):
        d.line([(x*S, y*S) for x, y in points], color, round(width*S), joint='curve')
        for p in points:
            dot(*p, width/2, color)

    def arc(x, y, r, start, end, color, width):
        line(color, width, *(polar(x, y, r, (start+(end-start)*i/48)*pi/180) for i in range(49)))

    def star(x, y, r, color, spin=0, n=4):
        poly(color, *(polar(x, y, r*(.36 if i % 2 else 1), spin+i*pi/n-pi/2) for i in range(n*2)))

    def heart(x, y, r, color):
        poly(color, *((x+r*sin(u)**3, y-r*(13*cos(u)-5*cos(2*u)-2*cos(3*u)-cos(4*u))/16)
                      for u in (i*tau/80 for i in range(80))))

    def sparkles():
        for i in range(10):
            x = (27, 47, 17, 40, 55)[i % 5]
            yy = ((i/5+t) % 1)*164-6
            r = 2.2+1.3*cos(2*a+i)
            if i % 3 == 0:
                star(224-x if i >= 5 else x, yy, r*1.85, alt)
            else:
                dot(224-x if i >= 5 else x, yy, r, main)

    def hand(x, y, angle, color):
        def p(u, v):
            return x+u*cos(angle)-v*sin(angle), y+v*cos(angle)+u*sin(angle)
        dot(x, y, 24, color)
        line(color, 28, p(0, 6), p(0, 21))
        for j, length in enumerate([39, 48, 51, 43]):
            line(color, 10, p(11*j-16, 0), p(13*j-19, -length))
        line(color, 13, p(-15, 9), p(-33, -13))

    def word(text, color):
        # Hand-lettered single-stroke capitals on a 4x6 grid.
        glyph = dict(T='0040 2026', H='0006 4046 0343', A='0611203146 0444', N='06004640',
                     K='0006 400346', S='40100102133344453606', O='103041453616050110',
                     P='06003041423303')
        scale = 4.5 if len(text) == 6 else 6
        for j, char in enumerate(text):
            baseline = 76+7*sin(a-j*.85)
            for path in glyph[char].split():
                line(color, scale*1.2, *((112+scale*((j-len(text)/2)*6+1+int(u)),
                                         baseline+scale*(int(v)-3)) for u, v in zip(path[::2], path[1::2])))

    sparkles()
    if name in ('lol', 'thinking', 'sleepy', 'cool'):
        dot(112, y, 44, Y)
        if name == 'lol':
            for i in (-1, 1):
                x = 112+i*19
                line(bg, 5, (x+i*6, y-16), (x-i*6, y-9), (x+i*6, y-6))
                u = (2*t) % 1
                ellipse(x+i*(14+18*u), y-1+27*u*u, 6-4*u, 8-5*u, B)
            ellipse(112, y+16, 19, 12+5*c, bg)
            ellipse(112, y+22+3*c, 11, 5, R)
        elif name == 'cool':
            for i in (-1, 1):
                x = 112+20*i
                box(x-19, y-16, 38, 24, 10, INK)
                line(B, 3, (x-6+5*c, y), (x+5*c, y-9))
            line(INK, 5, (73, y-14), (151, y-14))
            arc(112, y+6, 19, 24, 115, INK, 5)
            star(146, y-12, 8+5*c, W)
        elif name == 'sleepy':
            for x in (94, 130):
                arc(x, y-10, 9, 25, 155, bg, 5)
            ellipse(112, y+16, 6, 8+4*c, bg)
            for j in range(2):
                u = (t+j*.5) % 1
                x, h, r = 142+30*u, 55-40*u, 7*sin(pi*u)
                line(B, 4*sin(pi*u), (x-r, h-r), (x+r, h-r), (x-r, h+r), (x+r, h+r))
        else:
            for x in (94, 127):
                dot(x+4*c, y-5, 5, bg)
            line(bg, 4, (84, y-18), (101, y-15))
            arc(127, y-13-3*s, 10, 210, 330, bg, 4)
            line(bg, 4, (102, y+15), (119, y+12))
            line(O, 17, (98, 107), (124, 110))
            line(O, 13, (119, 110), (140+4*s, 85))
            arc(166, 36, 10, 190, 450, B, 5)
            dot(166, 56, 3, B)
    elif name == 'hello':
        hand(110, 86+4*c, .45*s, Y)
        arc(111, 80, 66, 192, 218+10*s, B, 4)
        arc(111, 80, 65, -42+10*s, -14, V, 4)
    elif name == 'applause':
        u = (1-cos(2*a))/2
        hand(133-14*u, 89, -.36, O)
        hand(92+17*u, 95, -.36, Y)
        for angle in (-1.5, -.95, -.4):
            line(W, 4, polar(131, 50, 15+3*u, angle), polar(131, 50, 16+20*u, angle))
    elif name == 'party':
        poly(Y, (66, 122), (87, 60), (127, 101))
        poly(R, (72, 104), (78, 86), (102, 110), (85, 115))
        line(O, 9, (87, 60), (127, 101))
        for j in range(20):
            u = (t+j*.37) % 1
            x, h = polar(110, 77, 10+84*u, -1.65+(j*7 % 20)*.09)
            h += 45*u*u
            line((B, Y, R, G)[j % 4], 5*sin(pi*u), (x, h), polar(x, h, 9, 2*a+j))
    elif name == 'fire':
        for x, h, r, col in [(112, 91, 35, R), (112, 95, 30, O), (112, 102, 19, Y)]:
            dot(x, h, r, col)
            poly(col, (x-r, h), (x-r*.7, h-r*1.5), (x-r*.5, h-r*1.1),
                 (x+7*sin(a+r), h-r*(2.15+.2*c)), (x+r*.55, h-r*.85),
                 (x+r*.8, h-r*1.35), (x+r, h))
    elif name == 'trophy':
        for x in (76, 148):
            arc(x, y-16, 18, -90, 180 if x < 112 else 90, O, 8)
            if x == 76:
                arc(x, y-16, 18, 180, 270, O, 8)
        line(O, 13, (112, y), (112, y+40))
        line(Y, 10, (89, y+40), (135, y+40))
        dot(112, y-6, 32, Y)
        box(80, y-40, 64, 35, 2, Y)
        star(112, y-12, 17, O, .2*s, 5)
        star(142, y-36, 10+6*c, W)
    elif name == 'rocket':
        poly(Y, (76, y+20), (52+8*c, y+61-8*c), (94, y+38))
        poly(R, (64, y+21), (71, y-6), (99, y-16), (128, y+13), (118, y+42), (90, y+48))
        poly(W, (75, y+14), (109, y-26), (140, y-38), (151, y-38), (151, y-25),
             (139, y+5), (99, y+37))
        poly(R, (122, y-31), (151, y-38), (145, y-10))
        dot(114, y-1, 13, INK)
        dot(114, y-1, 9, B)
    elif name == 'hug':
        heart(112, y-2, 46+3*c, R)
        for i in (-1, 1):
            arc(112+28*i, y+5, 24, 35 if i < 0 else -25, 205 if i < 0 else 145, Y, 13)
            dot(112+i*(12-5*c), y+20, 12, Y)
            arc(112+i*13, y-10, 6, 200, 340, bg, 4)
        arc(112, y-3, 7, 15, 165, bg, 4)
    elif name == 'kiss':
        poly(R, (58, y), (88, y-21), (103, y-23), (112, y-17), (122, y-23),
             (136, y-21), (166, y), (132, y+24), (92, y+24))
        ellipse(112, y+2, 31-16*s, 4+3*c, bg)
        heart(153+16*t, y-17-37*t, 13*sin(pi*t), P)
    elif name == 'flowers':
        for j in (-1, 1, 0):
            x, h = 112+34*j+5*s, 45+21*abs(j)+4*cos(a+j)
            line(G, 6, (112, 121), (x, h))
            for k in range(6):
                dot(*polar(x, h, 13, tau*k/6+.25*c), 10, (P, R, V)[j])
            dot(x, h, 9, Y)
        poly(O, (85, 92), (140, 92), (112, 135))
        line(Y, 5, (99, 109), (125, 109))
    elif name == 'hearts':
        for j in range(9):
            u = (j*.38+t) % 1
            heart(63+j%3*49+6*sin(a+j), u*168-8, (16+j%3*3)*sin(pi*u), (R, P, V)[j%3])
    elif name == 'letter':
        poly(O, (61, 70), (112, 33), (163, 70))
        box(61, 70, 102, 56, 5, Y)
        box(72, 40+16*c, 80, 71, 5, W)
        heart(112, 62+16*c, 16, R)
        poly(O, (61, 70), (112, 103), (163, 70), (163, 124), (61, 124))
        poly(Y, (61, 124), (112, 92), (163, 124))
    elif name == 'listening':
        arc(112, y-2, 41, 170, 370, V, 10)
        for i in (-1, 1):
            box(100+i*38, y-2, 24, 39, 11, G)
            box(106+i*29, y-5, 12, 45, 6, V)
        for i in range(-2, 3):
            h = 10+6*cos(2*a+i)
            line(Y, 4, (112+7*i, y-h), (112+7*i, y+h))
    elif name == 'dance':
        line(V, 4, (112, 0), (112, 40))
        dot(112, y, 45, V)
        # Mirror tiles rotate around the sphere at a constant angular speed.
        for j in range(-3, 4):
            r = (44**2-(11*j)**2)**.5
            for k in range(16):
                angle = (t+k/16)*tau
                if cos(angle) <= .1:
                    continue
                x = 112+r*sin(angle)
                w = r*.32*cos(angle)
                box(x-w/2, y+11*j-5, w, 9, 1, (W, B, R, G)[(k+j)%4])
        star(82, y-28, 13+6*c, W)
        star(149, y+17, 13-6*c, W)
    elif name == 'equalizer':
        for j in range(-4, 5):
            h = 8+(31-abs(j)*3)*(1+cos(a+j*1.6))/2+6*sin(2*a+j)
            line((G, B, V, R, Y)[abs(j)], 9, (112+14*j, 76-h), (112+14*j, 76+h))
    elif name == 'vinyl':
        dot(107, 76, 53, V)
        dot(107, 76, 50, '#141426')
        for r in range(26, 49, 7):
            for j in (0, 180):
                arc(107, 76, r, 360*t+j, 360*t+j+50, '#64548b', 3)
        dot(107, 76, 20, R)
        dot(*polar(107, 76, 12, a), 4, W)
        dot(107, 76, 5, INK)
        line(G, 6, (163, 38), (163, 86), (143, 102))
        dot(163, 38, 10, W)
    elif name == 'mic':
        u = (1-c)/2
        x, h = 112-23*cos(a+.4), 50+44*u-22*sin(a+.4)
        tip = polar(x, h, 59, a+.4)
        line(V, 17, (x, h), tip)
        dot(x, h, 25, G)
        line(bg, 4, polar(x, h, 23, a+.4-pi/2), polar(x, h, 23, a+.4+pi/2))
        star(163, 103, 13*u, Y)
    elif name == 'rainbow':
        for j, col in enumerate([R, O, Y, G, B, V]):
            arc(112, 99, 56-8*j, 180, 360, col, 8)
        for i in (-1, 1):
            x = 112+i*(48+6*c)
            for k in (-1, 0, 1):
                dot(x+13*k, 99+5*i*s-6*(1-abs(k)), 13, W)
    elif name == 'rain':
        for j in range(5):
            u = (t+j*.4) % 1
            x, h = 83+17*j-9*u, 72+54*u
            line(B, 6*sin(pi*u), (x, h), (x-4, h+9))
        for j in (-1, 1, 0):
            dot(112+29*j+6*s, 51+10*abs(j), 29-9*abs(j), W)
        box(82+6*s, 61, 60, 20, 0, W)
    elif name == 'moon':
        dot(110, y, 47, Y)
        dot(130, y-17, 43, bg)
        for j, (x, h) in enumerate(((125, 50), (152, 74), (107, 80))):
            star(x, h, 11+6*cos(a+2*j), W)
    elif name == 'wave':
        dot(136, 63+6*s, 30, Y)
        for k, color in enumerate((B, G, '#218ea2')):
            edge = [(x, 76+16*k+11*sin(a+x/16+k)) for x in range(51, 174)]
            poly(color, *edge, (173, 120), (51, 120))
            if k == 0:
                line(W, 5, *edge)
    elif name == 'sprout':
        h = 69+9*c
        line(G, 6, (112, 107), (112, h))
        for i in (-1, 1):
            x, yy = 112+20*i, h+9*i
            poly(G, (112, yy+16), (x-13*i, yy-6), (x+22*i, yy-18), (x+15*i, yy+4))
            line(bg, 2, (112+3*i, yy+14), (x+5*i, yy-3))
        poly(O, (83, 94), (141, 94), (132, 129), (92, 129))
        line(Y, 11, (81, 96), (143, 96))
    elif name == 'coffee':
        arc(146, 81, 17, -90, 90, B, 9)
        box(73, 55, 73, 60, 21, W)
        box(73, 55, 73, 25, 3, W)
        ellipse(109, 56, 32, 6, '#6e4139')
        heart(110, 86, 14, R)
        line(B, 7, (64, 118), (155, 118))
        for j in (-1, 0, 1):
            line(V, 4, *((109+16*j+4*sin(a+i/5+j), 44-i) for i in range(24)))
    elif name == 'busy':
        box(50, 40, 124, 68, 34, B)
        poly(B, (71, 91), (66, 123), (105, 101))
        for j in (-1, 0, 1):
            dot(112+27*j, 78-13*max(0, cos(a-j*1.3)), 8, bg)
    elif name == 'idea':
        dot(112, y-8, 32, Y)
        poly(Y, (83, y+5), (141, y+5), (126, y+32), (98, y+32))
        line(O, 5, (102, y-5), (112, y+5), (122, y-5))
        line(O, 5, (112, y+5), (112, y+28))
        for j in range(2):
            line(B, 7, (99+3*j, y+32+10*j), (125-3*j, y+32+10*j))
        for j in range(7):
            angle = pi+j*pi/6
            line(Y, 4, polar(112, y-8, 42, angle), polar(112, y-8, 51+7*c, angle))
    elif name == 'oops':
        word('OOPS', Y)
        for i in (-1, 1):
            line(R, 6, (112+45*i, 39), (112+(50+9*c)*i, 27))
    elif name == 'thanks':
        word('THANKS', G)
        heart(112, 36, 13+3*s, R)
        line(Y, 5, (68, 110), (156, 110))
    else:
        raise ValueError(name)
    return img.resize((224, 152), Image.Resampling.LANCZOS).quantize(64)


if __name__ == '__main__':
    for names, palette in zip(SETS, PALETTES, strict=True):
        for name in names.split():
            frames = [frame(name, palette, j) for j in range(16)]
            path = OUT / f'{name}.gif'
            frames[0].save(path, save_all=True, append_images=frames[1:], loop=0, duration=80)
            with Image.open(path) as gif:
                assert gif.n_frames == 16 and gif.info['loop'] == 0
                assert path.stat().st_size < 160_000
