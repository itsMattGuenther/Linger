// A share's pictures on the graphics card, on Windows (#1030, `windows.rs`):
// the captured screen made into what the H.264 encoder takes, NV12 in
// BT.709's limited range, shrunk to the share's size on the way; and small
// copies of what's sent, for the preview and the look for black.
//
// Shrinking reads four taps around each pixel's middle, each a bilinear
// read, so the four together average the pixels it covers (`tap` in
// `windows.rs` has where they sit).

cbuffer Fit : register(b0)
{
    // How much of the source texture the picture fills, in its uv: a
    // capture's texture can be bigger than the window in it.
    float2 extent;
    // How far each tap sits from a pixel's middle, in the source's uv.
    float2 tap;
};

Texture2D picture : register(t0);
Texture2D<float> luma_plane : register(t1);
Texture2D<float2> chroma_plane : register(t2);
SamplerState smooth : register(s0);

struct Pixel
{
    float4 position : SV_Position;
    float2 uv : TEXCOORD0;
};

// One triangle over the whole viewport, with no vertices to upload.
Pixel cover(uint id : SV_VertexID)
{
    Pixel pixel;
    float2 corner = float2((id << 1) & 2, id & 2);
    pixel.position = float4(corner * float2(2, -2) + float2(-1, 1), 0, 1);
    pixel.uv = corner * extent;
    return pixel;
}

float3 rgb_at(float2 uv)
{
    return picture.Sample(smooth, uv).rgb;
}

float3 box(float2 uv)
{
    return 0.25 * (rgb_at(uv + float2(-tap.x, -tap.y)) + rgb_at(uv + float2(tap.x, -tap.y))
                 + rgb_at(uv + float2(-tap.x, tap.y)) + rgb_at(uv + float2(tap.x, tap.y)));
}

// NV12's first plane: brightness, 16 to 235.
float to_luma(Pixel pixel) : SV_Target
{
    float3 rgb = box(pixel.uv);
    return (16.0 + 219.0 * dot(rgb, float3(0.2126, 0.7152, 0.0722))) / 255.0;
}

// NV12's second plane, a quarter the pixels: blue and red difference, 16 to 240.
float2 to_chroma(Pixel pixel) : SV_Target
{
    float3 rgb = box(pixel.uv);
    return float2(
        (128.0 + 224.0 * dot(rgb, float3(-0.1146, -0.3854, 0.5))) / 255.0,
        (128.0 + 224.0 * dot(rgb, float3(0.5, -0.4542, -0.0458))) / 255.0);
}

float3 yuv_at(float2 uv)
{
    float y = (luma_plane.Sample(smooth, uv) * 255.0 - 16.0) / 219.0;
    float2 c = (chroma_plane.Sample(smooth, uv) * 255.0 - 128.0) / 224.0;
    return saturate(float3(y + 1.5748 * c.y, y - 0.1873 * c.x - 0.4681 * c.y, y + 1.8556 * c.x));
}

// What's sent, back in colour and smaller: the preview.
float4 from_nv12(Pixel pixel) : SV_Target
{
    float2 uv = pixel.uv;
    float3 rgb = 0.25 * (yuv_at(uv + float2(-tap.x, -tap.y)) + yuv_at(uv + float2(tap.x, -tap.y))
                       + yuv_at(uv + float2(-tap.x, tap.y)) + yuv_at(uv + float2(tap.x, tap.y)));
    return float4(rgb, 1);
}

// A picture smaller still: the look, from the preview.
float4 shrink(Pixel pixel) : SV_Target
{
    return float4(box(pixel.uv), 1);
}
