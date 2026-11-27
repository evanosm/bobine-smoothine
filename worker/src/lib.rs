//! Smoothine : flou de bougé guidé par le mouvement. Chaque image devient la moyenne de
//! sous-images calculées par RIFE 4.25 pendant l'ouverture d'un obturateur virtuel (`shutter.rs`),
//! étalées le long du flux optique, en shaders WGSL sur wgpu ; plus le protocole 1 des programmes
//! natifs de Bobine.
//!
//! Les poids (safetensors f16) sont dans le dossier `models/` du paquet du plugin.

pub mod frames;
pub mod gpu;
pub mod protocol;
pub mod retime;
pub mod rife;
pub mod safetensors;
pub mod shutter;
