<?php

namespace App\Models;

use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\Relations\BelongsTo;

class Respondent extends Model
{
    protected $fillable = [
        'user_id',
        'kode_kpm',
        'wilayah',
        'klaster',
        'answers',
        'is_tabulated',
        'tabulated_at',
        'tabulated_row',
    ];

    protected $casts = [
        'answers' => 'array',
        'is_tabulated' => 'boolean',
        'tabulated_at' => 'datetime',
    ];

    public function user(): BelongsTo
    {
        return $this->belongsTo(User::class);
    }
}
