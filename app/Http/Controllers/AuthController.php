<?php

namespace App\Http\Controllers;

use App\Models\Respondent;
use App\Models\User;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Auth;

class AuthController extends Controller
{
    public function login(Request $request): JsonResponse
    {
        $data = $request->validate([
            'access_code' => ['required', 'string', 'max:32'],
        ]);

        $code = strtoupper(trim($data['access_code']));
        $user = User::where('access_code', $code)->first();

        if (!$user) {
            return response()->json([
                'message' => 'Kode akses tidak valid. Gunakan SAFIQ atau FARIK.',
            ], 422);
        }

        Auth::login($user, true);
        $request->session()->regenerate();

        return response()->json([
            'user' => [
                'id' => $user->id,
                'name' => $user->name,
                'access_code' => $user->access_code,
            ],
        ]);
    }

    public function logout(Request $request): JsonResponse
    {
        Auth::logout();
        $request->session()->invalidate();
        $request->session()->regenerateToken();

        return response()->json(['ok' => true]);
    }

    public function me(Request $request): JsonResponse
    {
        $user = $request->user();
        if (!$user) {
            return response()->json(['user' => null]);
        }

        return response()->json([
            'user' => [
                'id' => $user->id,
                'name' => $user->name,
                'access_code' => $user->access_code,
            ],
        ]);
    }
}
