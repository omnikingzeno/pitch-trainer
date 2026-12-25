/**
 * The separation models, each pinned to one revision. The files are downloaded
 * on first use and checked against these hashes; none are bundled.
 */
export interface ModelFile {
  file: string;
  bytes: number;
  sha256: string;
}

/** What to download for a model. */
export interface ModelDownload {
  baseUrl: string;
  files: readonly ModelFile[];
}

export interface ModelPiece extends ModelFile {
  /** Tensor names: read from the inputs or an earlier piece, and written for later ones. */
  inputs: readonly string[];
  outputs: readonly string[];
}

/** HTDemucs, split into chained ONNX pieces. */
export const MODEL_REPO = 'https://huggingface.co/monteslu/htdemucs-web-onnx';
export const MODEL_BASE_URL = `${MODEL_REPO}/resolve/a4a57cc0cf707e5b9a3e6ad3c2c4b21fcbe608c1/`;

/** Final outputs: the frequency branch and the time branch. */
export const MODEL_OUTPUTS = { freq: 'x', time: 'xt' } as const;

export const MODEL_PIECES: readonly ModelPiece[] = [
  {
    file: 'htdemucs_p00.onnx',
    bytes: 28110,
    sha256: 'dc981b294afd05180890334d7a1994bd01af049c828634f5e9589c996baf9342',
    inputs: ['mag','mix'],
    outputs: ['/Div_1_output_0','/Unsqueeze_1_output_0','/Unsqueeze_2_output_0','/Unsqueeze_3_output_0','/Unsqueeze_output_0','/encoder.0/dconv/Add_output_0'],
  },
  {
    file: 'htdemucs_p01.onnx',
    bytes: 16551977,
    sha256: 'a3dbe16bfa14cc438bc9906e7949658794d4df8a23260815d4ebc7bbaa0e2cba',
    inputs: ['/encoder.0/dconv/Add_output_0'],
    outputs: ['/Add_2_output_0'],
  },
  {
    file: 'htdemucs_p02.onnx',
    bytes: 293808,
    sha256: '2dd65ec05b6d1b3eba32394b7c39c3081d7086542373a5011e01a414b4f8504e',
    inputs: ['/Add_2_output_0'],
    outputs: ['/encoder.1/Mul_2_output_0'],
  },
  {
    file: 'htdemucs_p03.onnx',
    bytes: 6207085,
    sha256: 'e306ad650ef8f41c34f5c68b0f25fbc2d9944ebecc810dddfd00e96f9370bf82',
    inputs: ['/encoder.1/Mul_2_output_0'],
    outputs: ['/crosstransformer/Reshape_5_output_0','/encoder.2/Mul_2_output_0','/encoder.3/Mul_2_output_0'],
  },
  {
    file: 'htdemucs_p04.onnx',
    bytes: 21052,
    sha256: 'b67b06ddbacdce6d25f3c2390018b1c3cac81124e85e99abeaab223b7a5ea4bd',
    inputs: ['/Div_1_output_0'],
    outputs: ['/tencoder.0/dconv/Add_output_0'],
  },
  {
    file: 'htdemucs_p05.onnx',
    bytes: 36401,
    sha256: '72800f59b4897a8d4768ae89a60712c24c3b35528348b6d3298a53cceed1df2a',
    inputs: ['/tencoder.0/dconv/Add_output_0'],
    outputs: ['/tencoder.0/Mul_2_output_0'],
  },
  {
    file: 'htdemucs_p06.onnx',
    bytes: 293435,
    sha256: '3a13a16ba15a5a6b1afb99597ab4dc72333d002d634964017244b46fec14be7d',
    inputs: ['/tencoder.0/Mul_2_output_0'],
    outputs: ['/tencoder.1/Mul_2_output_0'],
  },
  {
    file: 'htdemucs_p07.onnx',
    bytes: 6205601,
    sha256: '745602c473ea3887e483fd2ced4ed191356294c9591d0cf595c9cf048c81ebf1',
    inputs: ['/tencoder.1/Mul_2_output_0'],
    outputs: ['/crosstransformer/Transpose_6_output_0','/tencoder.2/Mul_2_output_0','/tencoder.3/Mul_2_output_0'],
  },
  {
    file: 'htdemucs_p08.onnx',
    bytes: 16789948,
    sha256: '9885a20cd42090b0033c2dc9be4f236b15e930896d0040caf684f0600402e0a0',
    inputs: ['/crosstransformer/Reshape_5_output_0','/crosstransformer/Transpose_6_output_0'],
    outputs: ['/crosstransformer/layers.0/norm_out/Transpose_1_output_0','/crosstransformer/layers_t.0/norm_out/Transpose_1_output_0','Transpose_token_200_out0','Transpose_token_206_out0'],
  },
  {
    file: 'htdemucs_p09.onnx',
    bytes: 12663168,
    sha256: 'c477f4ce84e2a936effab2a2c6260dba42a4062e02fddeb5f18afe1d2c757615',
    inputs: ['/crosstransformer/layers.0/norm_out/Transpose_1_output_0','/crosstransformer/layers_t.0/norm_out/Transpose_1_output_0','Transpose_token_200_out0','Transpose_token_206_out0'],
    outputs: ['/crosstransformer/layers.1/norm_out/Transpose_1_output_0','/crosstransformer/layers_t.1/norm_out/Transpose_1_output_0','Transpose_token_203_out0','Transpose_token_209_out0'],
  },
  {
    file: 'htdemucs_p10.onnx',
    bytes: 12656234,
    sha256: '56cc39a9bb812a5cd4daefe0a0d903dc7b752866d88694b4e7063dcf764a6060',
    inputs: ['/crosstransformer/layers.1/norm_out/Transpose_1_output_0','/crosstransformer/layers_t.1/norm_out/Transpose_1_output_0','Transpose_token_203_out0','Transpose_token_209_out0'],
    outputs: ['/crosstransformer/layers.2/norm_out/Transpose_1_output_0','/crosstransformer/layers_t.2/norm_out/Transpose_1_output_0','Transpose_token_212_out0','Transpose_token_218_out0'],
  },
  {
    file: 'htdemucs_p11.onnx',
    bytes: 12663251,
    sha256: '6bbb50b8afe31ea1dce6c9c2a5025d5dd35a05331841eeeade983ac443b21e09',
    inputs: ['/crosstransformer/layers.2/norm_out/Transpose_1_output_0','/crosstransformer/layers_t.2/norm_out/Transpose_1_output_0','Transpose_token_212_out0','Transpose_token_218_out0'],
    outputs: ['/crosstransformer/layers.3/norm_out/Transpose_1_output_0','/crosstransformer/layers_t.3/norm_out/Transpose_1_output_0','Transpose_token_215_out0','Transpose_token_221_out0'],
  },
  {
    file: 'htdemucs_p12.onnx',
    bytes: 12655956,
    sha256: '857583f4618a255f675cb146aef3276cf3aca682a0df34c05c2913ef6197ed50',
    inputs: ['/crosstransformer/layers.3/norm_out/Transpose_1_output_0','/crosstransformer/layers_t.3/norm_out/Transpose_1_output_0','Transpose_token_215_out0','Transpose_token_221_out0'],
    outputs: ['/Reshape_2_output_0','/crosstransformer/layers_t.4/norm_out/Add_output_0'],
  },
  {
    file: 'htdemucs_p13.onnx',
    bytes: 22007636,
    sha256: 'a72774f04ee131596066c9768f430f8671e85635a44b56972310e368a3a5f71b',
    inputs: ['/Reshape_2_output_0','/crosstransformer/layers_t.4/norm_out/Add_output_0','/encoder.3/Mul_2_output_0','/tencoder.3/Mul_2_output_0'],
    outputs: ['/decoder.0/Mul_2_output_0','/tdecoder.0/Mul_2_output_0'],
  },
  {
    file: 'htdemucs_p14.onnx',
    bytes: 5149584,
    sha256: '90542229d4662c01e428282838d1b39b840dfce7f2081a4ac5157e7b6fd3b6e3',
    inputs: ['/decoder.0/Mul_2_output_0','/encoder.2/Mul_2_output_0','/tdecoder.0/Mul_2_output_0','/tencoder.2/Mul_2_output_0'],
    outputs: ['/decoder.1/Mul_2_output_0','/tdecoder.1/Mul_2_output_0'],
  },
  {
    file: 'htdemucs_p15.onnx',
    bytes: 884773,
    sha256: 'e46d3a24d84627ed85b13328a07e2717a9ddfdfb7fe8e318739d08db022b97c3',
    inputs: ['/Add_2_output_0','/decoder.1/Mul_2_output_0','/encoder.1/Mul_2_output_0'],
    outputs: ['/decoder.3/Add_output_0'],
  },
  {
    file: 'htdemucs_p16.onnx',
    bytes: 441716,
    sha256: '1f4acdec85a277613cc7929d4f51601ce0a58bee5f77034f437192b7a8db0d66',
    inputs: ['/tdecoder.1/Mul_2_output_0','/tencoder.0/Mul_2_output_0','/tencoder.1/Mul_2_output_0'],
    outputs: ['/tdecoder.3/Add_output_0'],
  },
  {
    file: 'htdemucs_p17.onnx',
    bytes: 184145,
    sha256: '396a306a69ab388eb4b6773106c10862bb3249808109144c2d8e9b49c1d28988',
    inputs: ['/decoder.3/Add_output_0'],
    outputs: ['/decoder.3/dconv/Add_output_0'],
  },
  {
    file: 'htdemucs_p18.onnx',
    bytes: 43437,
    sha256: '488d9cb2672cb1211a719a9170c76eef1cf1d278d832f8a756ce4cfa85836346',
    inputs: ['/Unsqueeze_1_output_0','/Unsqueeze_output_0','/decoder.3/dconv/Add_output_0'],
    outputs: ['x'],
  },
  {
    file: 'htdemucs_p19.onnx',
    bytes: 73203,
    sha256: '331d197571f917b752416592b3cc776ede027a87258adf461d65bfd5753db327',
    inputs: ['/tdecoder.3/Add_output_0'],
    outputs: ['/tdecoder.3/dconv/Add_output_0'],
  },
  {
    file: 'htdemucs_p20.onnx',
    bytes: 30725,
    sha256: 'b7acdfcda80ca8d1f23768af12ec8b93d5b46d5f3918629859380ee5d864777e',
    inputs: ['/Unsqueeze_2_output_0','/Unsqueeze_3_output_0','/tdecoder.3/dconv/Add_output_0'],
    outputs: ['xt'],
  },
];

export const DEMUCS: ModelDownload = { baseUrl: MODEL_BASE_URL, files: MODEL_PIECES };

/** Spleeter's two-track model: one file finds the voice, the other the music. */
export const SPLEETER_REPO = 'https://huggingface.co/csukuangfj/sherpa-onnx-spleeter-2stems-fp16';
export const SPLEETER: ModelDownload = {
  baseUrl: `${SPLEETER_REPO}/resolve/93ba771920ade509f8cbd6825b1a90856c797e08/`,
  files: [
    { file: 'vocals.fp16.onnx', bytes: 19681017, sha256: '24cef84aedcd1fe87c0b743ef3370ad34dc1fabf6c9014d6128a75a538c7b668' },
    { file: 'accompaniment.fp16.onnx', bytes: 19681024, sha256: 'd14cea55793cc531a5875f5f4da08207d1c5ab9292e8e0099a104eecb014fcc0' },
  ],
};

export const downloadBytes = (model: ModelDownload) => model.files.reduce((sum, f) => sum + f.bytes, 0);
